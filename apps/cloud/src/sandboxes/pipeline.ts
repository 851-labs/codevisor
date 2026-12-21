import type { CloudMachinePresence, Sandbox, SandboxSetupStage } from "@codevisor/api"
import {
  bootstrapMachine,
  installWindowsMachine,
  resolveSandboxRelease,
  waitForWindowsInstall,
  type CreatedMachine,
  type SandboxProvider,
  type SandboxRelease
} from "@codevisor/sandboxes/core"

import { cloneProject } from "./clone.js"
import { pushEnvironment } from "./environment-push.js"
import { messageOf } from "./errors.js"
import {
  connectFor,
  isoNow,
  recordWriter,
  SANDBOX_OWNER_TAG,
  type ManagerDeps,
  type RecordWriter
} from "./manager-deps.js"
import { restoreFromPackage } from "./package-restore.js"
import type { StoredSandbox } from "./records.js"
import { recoverMachine } from "./recover-machine.js"
import { sandboxReach } from "./sandbox-reach.js"
import { SETUP_HEARTBEAT_MS } from "./setup-lease.js"
import { cleanFailedProvision } from "./teardown.js"
import { placeWorkspace, startRequestedAgent } from "./workspace.js"

const JOIN_TIMEOUT_MS = 3 * 60 * 1000
const JOIN_POLL_MS = 1000

export const provision = async (
  deps: ManagerDeps,
  initial: StoredSandbox & { readonly provisionId: string; readonly setupOwner: string },
  recovering = false
): Promise<Sandbox> => {
  const record = recordWriter(deps, initial)
  const say = (line: string) => deps.log(initial.id, [line])
  const lease = { userId: deps.userId, id: initial.id, owner: initial.setupOwner }
  const heartbeat = setInterval(() => {
    void deps.services.store.setups
      .renew(lease)
      .catch((cause: unknown) => console.error("Could not renew sandbox setup", messageOf(cause)))
  }, SETUP_HEARTBEAT_MS)
  try {
    if (initial.cancelled) throw new Error("Sandbox setup was cancelled")
    if (recovering) return await resumeSteps(deps, record, say)
    return await runSteps(deps, record, say)
  } catch (cause) {
    const { setupOwner: _owner, setupAction: _action, ...current } = record.current()
    const failed = await record.replace({
      ...current,
      provisionId: initial.provisionId,
      state: "failed",
      error: messageOf(cause)
    })
    await say(`Setting up ${initial.name} failed: ${messageOf(cause)}`)
    await cleanFailedProvision(deps, await deps.records.existing(initial.id))
    return failed
  } finally {
    clearInterval(heartbeat)
  }
}

const runSteps = async (
  deps: ManagerDeps,
  record: RecordWriter,
  say: (line: string) => Promise<void>,
  recovering = false
): Promise<Sandbox> => {
  const { provider, options } = await connectFor(deps, record.current())
  const steps = stepper(deps, record)
  const sandbox = record.current()

  await steps.begin("create")
  const windows = options.platform === "win32"
  const channel = deps.bootstrap.installEnvironment?.CODEVISOR_SERVER_ARCHIVE_BASE
    ? "development"
    : (sandbox.releaseChannel ?? "stable")
  if (windows) await say(`Checking the Windows server release (${channel})`)
  else await say(`Using the ${channel} server release`)
  const release = await resolveSandboxRelease({
    ...deps.bootstrap,
    platform: windows ? "win32" : undefined,
    releaseChannel: sandbox.releaseChannel
  })
  let created: CreatedMachine
  if (recovering) {
    created = await recoverMachine(deps, provider, sandbox, options.platform)
  } else {
    await say(`Creating ${sandbox.name} on ${provider.definition.displayName}`)
    created = await provider.create(
      {
        name: sandbox.name,
        tags: { owner: SANDBOX_OWNER_TAG, machine: sandbox.provisionId ?? sandbox.id }
      },
      options
    )
  }
  await record.update({
    providerMachineId: created.providerMachineId,
    platform: created.platform,
    ...(created.expiresAt === undefined ? {} : { expiresAt: created.expiresAt })
  })
  await created.waitUntilReady?.()
  await steps.end("create")
  await steps.through("boot")

  await record.update({ state: "bootstrapping" })
  const joined = await installAndJoin(
    deps,
    record,
    provider,
    created.preinstalled === true,
    say,
    release
  )
  await record.update({ ...joined, state: "syncing" })
  return finishSetup(deps, record, provider, say)
}

const resumeSteps = async (
  deps: ManagerDeps,
  record: RecordWriter,
  say: (line: string) => Promise<void>
): Promise<Sandbox> => {
  const sandbox = record.current()
  await say("Resuming sandbox setup after a cloud restart")
  if (sandbox.state === "creating" && sandbox.steps?.some((step) => step.stage === "create")) {
    return runSteps(deps, record, say, true)
  }
  const { provider } = await connectFor(deps, sandbox)
  if (!sandbox.providerMachineId)
    throw new Error("Cloud restarted during VM creation. Retry setup.")
  const resumingClone = sandbox.setupAction === "placing" && sandbox.cloneId !== undefined
  if (sandbox.setupAction && sandbox.setupAction !== "restored" && !resumingClone) {
    throw new Error(
      "Cloud restarted during a workspace operation. Setup stopped to avoid repeating it."
    )
  }
  if (sandbox.state === "bootstrapping") {
    const joined = await resumeJoin(deps, record, provider, sandbox.providerMachineId, say)
    await record.update({ ...joined, state: "syncing" })
  }
  const current = record.current()
  if ((current.state !== "syncing" && current.state !== "cloning") || !current.deviceId)
    throw new Error("Cloud restarted before the VM was ready. Retry setup.")
  return finishSetup(deps, record, provider, say)
}

const resumeJoin = async (
  deps: ManagerDeps,
  record: RecordWriter,
  provider: SandboxProvider,
  id: string,
  say: (line: string) => Promise<void>
) => {
  const sandbox = record.current()
  const steps = stepper(deps, record)
  const signIn = sandbox.steps?.find((step) => step.stage === "signIn")
  const install = sandbox.steps?.find((step) => step.stage === "install")
  if (!signIn && !install) {
    const release = await resolveSandboxRelease({
      ...deps.bootstrap,
      platform: sandbox.platform,
      releaseChannel: sandbox.releaseChannel
    })
    return installAndJoin(deps, record, provider, false, say, release)
  }
  if (!signIn && sandbox.platform === "win32") {
    if (!install?.endedAt) {
      await say("Checking installation on the existing Windows VM")
      await waitForWindowsInstall(provider, id)
      await steps.end("install")
    }
    return installAndJoin(deps, record, provider, true, say, {})
  }
  await say("Checking whether the existing VM has joined your account")
  const joined = await waitForJoined(deps, sandbox)
  if (!signIn) {
    if (!install?.endedAt) await steps.end("install")
    await steps.begin("signIn")
  }
  if (!signIn?.endedAt) await steps.end("signIn")
  return joined
}

const finishSetup = async (
  deps: ManagerDeps,
  record: RecordWriter,
  provider: SandboxProvider,
  say: (line: string) => Promise<void>
): Promise<Sandbox> => {
  const steps = stepper(deps, record)
  const sandbox = record.current()
  const reach = sandboxReach(provider, sandbox)
  if (!sandbox.steps?.some((step) => step.stage === "sync" && step.endedAt)) {
    await steps.begin("sync")
    let selected: string | undefined
    if (sandbox.platform === "win32" && !sandbox.restoreFrom) {
      selected = sandbox.agent?.harness ?? (await deps.records.existing(sandbox.id)).harnessId
    }
    const pushed = await pushEnvironment(reach, deps.environment, selected)
    await say(
      `Copied ${pushed.entries} settings and sign-ins, ${pushed.skillBlobs} skills and ${pushed.gitHosts.length} git sign-ins`
    )
    for (const failed of pushed.failedSteps) await say(`Applying on the sandbox failed: ${failed}`)
    await steps.end("sync")
  }
  if (!sandbox.remoteProjectId) {
    await record.update({ state: "cloning" })
    if (!sandbox.cloneId) await steps.begin("clone")
    await record.update({ setupAction: "placing" })
    let cloned: string | undefined
    if (sandbox.repoUrl !== undefined) {
      cloned = await cloneProject(deps, record, provider, reach)
      const { cloneId: _clone, cloneProgress: _progress, ...prepared } = record.current()
      await record.replace(prepared)
    }
    const placed = await placeWorkspace(
      reach,
      record.current(),
      cloned,
      deps.services.runtime.newId,
      () => isoNow(deps)
    )
    const { setupAction: _placing, ...placedRecord } = record.current()
    await record.replace({ ...placedRecord, ...placed })
  }
  const placed = record.current()
  const remoteProjectId = placed.remoteProjectId
  if (!remoteProjectId) throw new Error("The sandbox didn't report its project ID.")
  if (placed.agent && !placed.agentId) {
    const started = await startRequestedAgent(
      reach,
      placed,
      { remoteProjectId },
      deps.services.runtime.clock,
      say,
      async () => {
        await record.update({ setupAction: "starting" })
      }
    )
    const { setupAction: _launch, ...withAgent } = record.current()
    await record.replace({ ...withAgent, ...started })
  }
  const restoring = record.current()
  if (restoring.restoreFrom !== undefined) {
    if (restoring.setupAction !== "restored") {
      await restoreFromPackage(
        deps,
        reach,
        { ...restoring, restoreFrom: restoring.restoreFrom },
        remoteProjectId,
        say,
        async () => {
          await record.update({ setupAction: "restoring" })
        }
      )
      await record.update({ setupAction: "restored" })
    }
    await deps.services.store.removeArchive(deps.userId, restoring.restoreFrom)
    await deps.records.remove(restoring.restoreFrom)
  }
  await steps.end("clone")
  await say(`${sandbox.name} is ready`)
  const {
    provisionId: _attempt,
    setupOwner: _owner,
    setupAction: _action,
    ...ready
  } = record.current()
  return record.replace({
    ...ready,
    state: "ready",
    lastActiveAt: isoNow(deps)
  })
}

const installAndJoin = async (
  deps: ManagerDeps,
  record: RecordWriter,
  provider: SandboxProvider,
  preinstalled: boolean,
  say: (line: string) => Promise<void>,
  release: SandboxRelease
): Promise<{ readonly deviceId: string; readonly machineId: string }> => {
  const sandbox = record.current()
  const steps = stepper(deps, record)
  if (!preinstalled) await steps.begin("install")
  const providerMachineId = sandbox.providerMachineId
  if (providerMachineId === undefined) throw new Error("The provider didn't return a sandbox")
  const { archive, ...overrides } = release
  if (archive && !preinstalled) {
    await say("Downloading and unpacking the Windows server and its bundled dependencies")
    const installed = await installWindowsMachine(provider, providerMachineId, archive)
    await deps.log(sandbox.id, outputTail(installed.stdout))
    await steps.end("install")
  }
  const installedBeforeJoin = preinstalled || archive !== undefined
  if (installedBeforeJoin) {
    await steps.begin("signIn")
    await say("Starting Codevisor and connecting it to your account")
  }
  const inviteCode = await deps.account.invite(provider.definition.id, sandbox.id)
  const result = await bootstrapMachine(provider, providerMachineId, {
    inviteCode,
    machineName: sandbox.name,
    platform: sandbox.platform,
    releaseChannel: sandbox.releaseChannel,
    preinstalled: installedBeforeJoin,
    ...deps.bootstrap,
    ...overrides
  })
  const output = `${result.stdout}\n${result.stderr}`.replaceAll(inviteCode, "[invite]")
  await deps.log(sandbox.id, outputTail(output))
  if (!installedBeforeJoin) {
    await steps.end("install")
    await steps.begin("signIn")
  }
  await say(`Waiting for ${sandbox.name} to join your account`)
  const joined = await waitForJoined(deps, sandbox)
  await say(`${sandbox.name} joined your account`)
  await steps.end("signIn")
  return joined
}

const waitForJoined = async (
  deps: ManagerDeps,
  sandbox: Sandbox
): Promise<{ readonly deviceId: string; readonly machineId: string }> => {
  const { clock } = deps.services.runtime
  const deadline = clock.now() + JOIN_TIMEOUT_MS
  while (clock.now() < deadline) {
    const joined = await joinedPresence(deps, sandbox)
    if (joined !== undefined) {
      return { deviceId: joined.deviceId, machineId: joined.serverId ?? `cloud:${joined.deviceId}` }
    }
    await clock.sleep(JOIN_POLL_MS)
  }
  throw new Error("Codevisor was installed, but the sandbox never came online on your account")
}

const joinedPresence = async (
  deps: ManagerDeps,
  sandbox: Sandbox
): Promise<CloudMachinePresence | undefined> => {
  const deviceId = (
    await deps.account.redeemedDevices([sandbox.id], Date.parse(sandbox.createdAt))
  ).get(sandbox.id)
  if (deviceId === undefined) return undefined
  return (await deps.account.presences()).find(
    (presence) => presence.deviceId === deviceId && presence.online
  )
}

const outputTail = (output: string): ReadonlyArray<string> =>
  output
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line !== "")
    .slice(-40)

interface Stepper {
  readonly begin: (stage: SandboxSetupStage) => Promise<void>
  readonly end: (stage: SandboxSetupStage) => Promise<void>
  readonly through: (stage: SandboxSetupStage) => Promise<void>
}

const stepper = (deps: ManagerDeps, record: RecordWriter): Stepper => {
  const planned = (stage: SandboxSetupStage) => record.current().plan?.includes(stage) === true
  const begin = async (stage: SandboxSetupStage) => {
    if (!planned(stage)) return
    const steps = (record.current().steps ?? []).filter((step) => step.stage !== stage)
    await record.update({ steps: [...steps, { stage, startedAt: isoNow(deps) }] })
  }
  const end = async (stage: SandboxSetupStage) => {
    if (!planned(stage)) return
    const steps = (record.current().steps ?? []).map((step) =>
      step.stage === stage ? { ...step, endedAt: isoNow(deps) } : step
    )
    await record.update({ steps })
  }
  return {
    begin,
    end,
    through: async (stage) => {
      await begin(stage)
      await end(stage)
    }
  }
}
