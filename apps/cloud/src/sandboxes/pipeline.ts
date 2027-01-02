import type { CloudMachinePresence, Sandbox } from "@codevisor/api"
import {
  bootstrapMachine,
  installWindowsMachine,
  resolveSandboxRelease,
  waitForWindowsInstall,
  type CreatedMachine,
  type SandboxProvider,
  type SandboxRelease
} from "@codevisor/sandboxes/core"

import { pushPreferences } from "./environment-push.js"
import { messageOf } from "./errors.js"
import {
  connectFor,
  connectForSetup,
  isoNow,
  recordWriter,
  SANDBOX_OWNER_TAG,
  type ManagerDeps,
  type RecordWriter
} from "./manager-deps.js"
import { restoreFromPackage } from "./package-restore.js"
import { prepareWorkspace } from "./prepare-workspace.js"
import type { StoredSandbox } from "./records.js"
import { recoverMachine } from "./recover-machine.js"
import { installRunner, runnerPlan, selectRunner } from "./runner-setup.js"
import { sandboxReach } from "./sandbox-reach.js"
import { SETUP_HEARTBEAT_MS } from "./setup-lease.js"
import { stepper } from "./setup-steps.js"
import { cleanFailedProvision, savePackage } from "./teardown.js"
import { workspaceFor } from "./workspace-recovery.js"
import { startRequestedAgent } from "./workspace.js"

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
  const { provider, options } = await connectForSetup(deps, record.current())
  const steps = stepper(deps, record)
  const sandbox = record.current()

  await steps.begin("create")
  const platform = options.platform ?? provider.definition.platform
  const windows = platform === "win32"
  const channel = deps.bootstrap.installEnvironment?.CODEVISOR_SERVER_ARCHIVE_BASE
    ? "development"
    : (sandbox.releaseChannel ?? "stable")
  if (windows) await say(`Checking the Windows server release (${channel})`)
  const plan = runnerPlan(sandbox, platform, provider)
  const linuxImage = provider.supportsLinuxImage?.(options) === true
  const release = await resolveSandboxRelease(
    {
      ...deps.bootstrap,
      preinstalled: plan === "pinned",
      platform: windows ? "win32" : undefined,
      releaseChannel: sandbox.releaseChannel
    },
    { linuxImage, runner: plan === "candidate" }
  )
  const runner = await selectRunner(
    deps,
    record,
    plan,
    release.runnerArchiveBase,
    release.managedServer
  )
  if (runner) await say("Using the standalone Linux runner")
  else if (!windows) await say(`Using the ${channel} server release`)
  let created: CreatedMachine
  if (recovering) {
    created = await recoverMachine(deps, provider, sandbox, options.platform)
  } else {
    await say(`Creating ${sandbox.name} on ${provider.definition.displayName}`)
    created = await provider.create(
      {
        name: sandbox.name,
        linuxServerVersion: runner ? undefined : release.linuxServerVersion,
        tags: { owner: SANDBOX_OWNER_TAG, machine: sandbox.provisionId ?? sandbox.id }
      },
      options
    )
  }
  const project = sandbox.accountId && (await deps.catalog.projectOf(sandbox.accountId))
  await record.update({
    providerMachineId: created.providerMachineId,
    ...(project ? { madeIn: project.id } : {}),
    platform: created.platform,
    ...(created.expiresAt === undefined ? {} : { expiresAt: created.expiresAt })
  })
  for (const note of created.notes ?? []) await say(note)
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
  if (sandbox.runner && !signIn) return installAndJoin(deps, record, provider, false, say, {})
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
  if (sandbox.runner) {
    await steps.end("sync")
    await record.update({ remoteProjectId: sandbox.runner.projectId })
  } else await prepareWorkspace({ deps, record, provider, reach, steps, say })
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
      },
      () => requireWanted(deps, placed.id)
    )
    const { setupAction: _launch, ...withAgent } = record.current()
    await record.replace({ ...withAgent, ...started })
  }
  const restoring = record.current()
  if (restoring.restoreFrom !== undefined && !(restoring.runner && restoring.cloudRecovery)) {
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
    if (restoring.restoreFrom === restoring.id) {
      if (restoring.deviceId)
        await deps.services.store.releaseArchive(deps.userId, restoring.id, restoring.deviceId)
    } else if (!restoring.runner) {
      if (deps.services.runtime.archiveObjects && restoring.hasSavedChats) {
        const checkpointAt = deps.services.runtime.clock.now()
        await savePackage(deps, record.current(), reach, true)
        await record.update({ checkpointAt })
      }
      await deps.services.store.removeArchive(deps.userId, restoring.restoreFrom)
      await deps.records.remove(restoring.restoreFrom)
    }
  }
  await steps.end("clone")
  const elapsed = deps.services.runtime.clock.now() - Date.parse(sandbox.createdAt)
  await say(`${sandbox.name} is ready. Setup took ${elapsed} ms`)
  const {
    provisionId: _attempt,
    setupOwner: _owner,
    setupAction: _action,
    replacingDevice,
    restoreFrom,
    ...ready
  } = record.current()
  const result = await record.replace({
    ...ready,
    ...(replacingDevice
      ? { previousDeviceIds: [...(ready.previousDeviceIds ?? []), replacingDevice] }
      : {}),
    ...(ready.runner && restoreFrom ? { cloudRecovery: true, hasSavedWork: false } : {}),
    ...(restoreFrom && !ready.runner && restoreFrom === ready.id
      ? { checkpointAt: deps.services.runtime.clock.now() }
      : {}),
    ...(restoreFrom && restoreFrom !== ready.id ? { restoreFrom } : {}),
    state: "ready",
    lastActiveAt: isoNow(deps)
  })
  if (ready.runner && ready.workspaceId && ready.deviceId && (replacingDevice || restoreFrom)) {
    const workspace = await workspaceFor(deps, record.current())
    if (workspace)
      await deps.account
        .reconnect?.(ready.workspaceId, ready.deviceId, workspace.chatKey)
        .catch(() => say("A chat will reconnect when it is opened"))
  }
  if (sandbox.platform === "linux" && !sandbox.runner) {
    deps.services.runtime.detach(
      pushPreferences(reach, deps.environment).catch((cause: unknown) =>
        say(`Copying sandbox preferences failed: ${messageOf(cause)}`)
      )
    )
  }
  return result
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
  if (sandbox.runner) {
    await installRunner(deps, record, provider, say)
    const joined = await waitForJoined(deps, sandbox)
    await steps.end("signIn")
    return joined
  }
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

const requireWanted = async (deps: ManagerDeps, id: string): Promise<void> => {
  if ((await deps.records.get(id))?.cancelled) throw new Error("Sandbox setup was cancelled")
}

const waitForJoined = async (
  deps: ManagerDeps,
  sandbox: Sandbox
): Promise<{ readonly deviceId: string; readonly machineId: string }> => {
  const { clock } = deps.services.runtime
  const deadline = clock.now() + JOIN_TIMEOUT_MS
  while (clock.now() < deadline) {
    await requireWanted(deps, sandbox.id)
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
