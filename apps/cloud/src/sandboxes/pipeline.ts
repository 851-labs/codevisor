import type { CloudMachinePresence, Sandbox, SandboxSetupStage } from "@codevisor/api"
import {
  bootstrapMachine,
  installWindowsMachine,
  resolveSandboxRelease,
  type SandboxProvider,
  type SandboxRelease
} from "@codevisor/sandboxes/core"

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
import { sandboxReach } from "./sandbox-reach.js"
import { cleanFailedProvision } from "./teardown.js"
import { placeWorkspace, startRequestedAgent } from "./workspace.js"

const JOIN_TIMEOUT_MS = 3 * 60 * 1000
const JOIN_POLL_MS = 1000

export const provision = async (
  deps: ManagerDeps,
  initial: StoredSandbox & { readonly provisionId: string }
): Promise<Sandbox> => {
  const record = recordWriter(deps, initial)
  const say = (line: string) => deps.log(initial.id, [line])
  try {
    return await runSteps(deps, record, say)
  } catch (cause) {
    await say(`Setting up ${initial.name} failed: ${messageOf(cause)}`)
    const failed = await record.update({
      provisionId: initial.provisionId,
      state: "failed",
      error: messageOf(cause)
    })
    await cleanFailedProvision(deps, await deps.records.existing(initial.id))
    return failed
  }
}

const runSteps = async (
  deps: ManagerDeps,
  record: RecordWriter,
  say: (line: string) => Promise<void>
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
  await say(`Creating ${sandbox.name} on ${provider.definition.displayName}`)
  const created = await provider.create(
    {
      name: sandbox.name,
      tags: { owner: SANDBOX_OWNER_TAG, machine: sandbox.provisionId ?? sandbox.id }
    },
    options
  )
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
  await record.update({ deviceId: joined.deviceId, machineId: joined.machineId, state: "syncing" })

  await steps.begin("sync")
  const reach = sandboxReach(provider, created)
  const pushed = await pushEnvironment(reach, deps.environment)
  await say(
    `Copied ${pushed.entries} settings and sign-ins, ${pushed.skillBlobs} skills and ${pushed.gitHosts.length} git sign-ins`
  )
  for (const failed of pushed.failedSteps) await say(`Applying on the sandbox failed: ${failed}`)
  await steps.end("sync")

  await record.update({ state: "cloning" })
  await steps.begin("clone")
  const placed = await placeWorkspace(reach, record.current(), deps.services.runtime.newId, () =>
    isoNow(deps)
  )
  const started = await startRequestedAgent(
    reach,
    record.current(),
    placed,
    deps.services.runtime.clock,
    say
  )
  const restoring = record.current()
  if (restoring.restoreFrom !== undefined) {
    await restoreFromPackage(
      deps,
      reach,
      { ...restoring, restoreFrom: restoring.restoreFrom },
      placed.remoteProjectId,
      say
    )
  }
  await steps.end("clone")
  await say(`${sandbox.name} is ready`)
  const { provisionId: _attempt, ...ready } = record.current()
  return record.replace({
    ...ready,
    state: "ready",
    remoteProjectId: placed.remoteProjectId,
    ...(placed.workspaceId === undefined ? {} : { workspaceId: placed.workspaceId }),
    ...(placed.workspaceOpenedAt === undefined
      ? {}
      : { workspaceOpenedAt: placed.workspaceOpenedAt }),
    ...started,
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
