import type { Sandbox } from "@codevisor/api"
import {
  resolveSandboxRelease,
  sandboxLifecycle,
  type ProviderMachineState,
  SandboxProviderError,
  startServerRequest,
  startRunnerRequest,
  type SandboxProvider
} from "@codevisor/sandboxes/core"

import { refreshSharedAccounts } from "./account-sync.js"
import { messageOf, SandboxFailure } from "./errors.js"
import {
  connectFor,
  connectWithOptions,
  isoNow,
  recordWriter,
  SANDBOX_OWNER_TAG,
  type ManagerDeps
} from "./manager-deps.js"
import { dropOriginal, settleMove } from "./move.js"
import type { StoredSandbox } from "./records.js"
import { field, sandboxReach, type SandboxReach } from "./sandbox-reach.js"

const ONLINE_TIMEOUT_MS = 3 * 60 * 1000
const ONLINE_POLL_MS = 2000
const DRAIN_PATH = "/v1/restart/drain"
const DRAIN_TIMEOUT_MS = 30 * 1000
const DRAIN_POLL_MS = 250
const WOKEN_GRACE_MS = 10 * 60 * 1000

export const stopSandbox = async (
  deps: ManagerDeps,
  sandbox: StoredSandbox,
  power: "paused" | "waking" = "paused",
  confirm: () => Promise<void> = () => Promise.resolve()
): Promise<Sandbox> => {
  const providerMachineId = runningId(sandbox)
  const { provider } = await connectFor(deps, sandbox)
  const stopped = await stopBetweenTurns(deps, provider, sandbox, async () => {
    await confirm()
    return sandboxLifecycle(provider).stop(providerMachineId)
  })
  const { expiresAt: _expired, ...rest } = sandbox
  const paused: Sandbox = {
    ...rest,
    providerMachineId: stopped.providerMachineId,
    power,
    ...(stopped.snapshot === undefined ? {} : { pausedSnapshot: stopped.snapshot })
  }
  await deps.records.put(paused)
  await deps.log(sandbox.id, [`Paused ${sandbox.name}`])
  return paused
}

const stopBetweenTurns = async <Stopped>(
  deps: ManagerDeps,
  provider: SandboxProvider,
  sandbox: StoredSandbox,
  stop: () => Promise<Stopped>
): Promise<Stopped> => {
  if (sandbox.runner || provider.pausing?.processes !== "stopped") return stop()
  const reach = sandboxReach(provider, sandbox)
  await pauseChats(deps, reach).catch((cause: unknown) =>
    deps.log(sandbox.id, [`Pausing the chats of ${sandbox.name} failed: ${messageOf(cause)}`])
  )
  try {
    return await stop()
  } catch (cause) {
    await reach.request("DELETE", DRAIN_PATH).catch(() => undefined)
    throw cause
  }
}

const pauseChats = async (deps: ManagerDeps, reach: SandboxReach): Promise<void> => {
  const { clock } = deps.services.runtime
  const deadline = clock.now() + DRAIN_TIMEOUT_MS
  let drain = await reach.request("POST", DRAIN_PATH, { reason: "sandboxPause" })
  while (field(drain, "state") === "draining") {
    if (clock.now() >= deadline) throw new Error("its chats didn't pause in time")
    await clock.sleep(DRAIN_POLL_MS)
    drain = await reach.request("GET", DRAIN_PATH)
  }
}

export const startSandbox = async (
  deps: ManagerDeps,
  sandbox: StoredSandbox,
  reason: "user" | "cleanup" = "user"
): Promise<Sandbox> => {
  if (sandbox.power === undefined) return sandbox
  runningId(sandbox, reason)
  const { error: _previousError, ...clean } =
    reason === "user" ? keptByWaking(sandbox, deps.services.runtime.clock.now()) : sandbox
  const record = recordWriter(deps, clean)
  await record.update({ power: "waking" })
  try {
    const { provider, options } = await connectWithOptions(deps, sandbox)
    if (provider.moving !== undefined)
      await record.update(await settleMove(deps, provider, sandbox.id))
    const awake = await sandboxLifecycle(provider).start(
      {
        providerMachineId: runningId(record.current(), reason),
        ...(sandbox.pausedSnapshot === undefined ? {} : { snapshot: sandbox.pausedSnapshot })
      },
      { name: sandbox.name, tags: { owner: SANDBOX_OWNER_TAG, machine: sandbox.id } },
      options,
      reason
    )
    await restoreServer(deps, sandbox, provider, awake.providerMachineId)
    const {
      power: _power,
      pausedSnapshot: _snapshot,
      leftoverSnapshots: _leftover,
      expiresAt: _expired,
      ...rest
    } = record.current()
    await deps.log(sandbox.id, [`Woke ${sandbox.name}`])
    const kept = await discardSnapshots(deps, sandbox, snapshotsOf(sandbox))
    const running: StoredSandbox = {
      ...rest,
      providerMachineId: awake.providerMachineId,
      ...(reason === "user" ? { archiveMigration: { state: "complete" as const } } : {}),
      lastActiveAt: isoNow(deps),
      ...(awake.expiresAt === undefined ? {} : { expiresAt: awake.expiresAt }),
      ...(kept.length === 0 ? {} : { leftoverSnapshots: kept })
    }
    const settled = await dropOriginal(deps, provider, running)
    const reach = sandboxReach(provider, settled)
    return await record.replace(await refreshSharedAccounts(deps, settled, reach))
  } catch (cause) {
    await deps.log(sandbox.id, [`Waking ${sandbox.name} failed: ${messageOf(cause)}`])
    await record.replace({
      ...record.current(),
      power: "paused",
      ...(cause instanceof SandboxProviderError && cause.provider === "runpod"
        ? { error: cause.message }
        : {})
    })
    throw new SandboxFailure(502, `${sandbox.name} didn't wake: ${messageOf(cause)}`)
  }
}

const keptByWaking = (sandbox: StoredSandbox, now: number): StoredSandbox => {
  if (sandbox.deletion === undefined) return sandbox
  const { backupError: _refusal, ...rest } = sandbox
  return { ...rest, deletion: { state: "woken", until: now + WOKEN_GRACE_MS } }
}

const restoreServer = async (
  deps: ManagerDeps,
  sandbox: Sandbox,
  provider: SandboxProvider,
  id: string
): Promise<void> => {
  try {
    await startServer(deps, provider, id, sandbox)
    await waitUntilOnline(deps, sandbox)
  } catch (cause) {
    if (provider.ephemeralInstallDir !== undefined) {
      await sandboxLifecycle(provider)
        .stop(id)
        .catch((error: unknown) =>
          deps.log(sandbox.id, [
            `Stopping ${sandbox.name} after a failed wake failed: ${messageOf(error)}`
          ])
        )
    }
    throw cause
  }
}

const isBeyondWaking = (
  provider: SandboxProvider,
  sandbox: StoredSandbox,
  state: ProviderMachineState
): boolean => {
  if (sandbox.pausedSnapshot !== undefined || sandbox.move !== undefined) return false
  return state === "gone" || (state === "stopped" && provider.pausing?.discard !== undefined)
}

export const hasLostItsMachine = async (
  deps: ManagerDeps,
  sandbox: StoredSandbox
): Promise<boolean> => {
  const id = sandbox.providerMachineId
  if (sandbox.power === undefined || id === undefined) return false
  const { provider } = await connectFor(deps, sandbox)
  return isBeyondWaking(provider, sandbox, (await provider.status(id)).state)
}

export const startForCleanup = async (
  deps: ManagerDeps,
  sandbox: StoredSandbox
): Promise<Sandbox | undefined> => {
  const id = sandbox.providerMachineId
  if (id === undefined) return undefined
  const { provider } = await connectFor(deps, sandbox)
  const { state } = await provider.status(id)
  if (isBeyondWaking(provider, sandbox, state)) return undefined
  if (state === "starting") throw new Error(`${sandbox.name} is still starting`)
  if (state !== "running") return startSandbox(deps, { ...sandbox, power: "paused" }, "cleanup")

  await startServer(deps, provider, id, sandbox)
  const { power: _power, ...running } = sandbox
  return running
}

const startServer = async (
  deps: ManagerDeps,
  provider: SandboxProvider,
  providerMachineId: string,
  sandbox: StoredSandbox
): Promise<void> => {
  if (sandbox.runner) {
    const result = await provider.exec(
      providerMachineId,
      startRunnerRequest(deps.bootstrap.serverEnvironment)
    )
    if (result.exitCode !== 0) throw new Error("The sandbox runner didn't start")
    return
  }
  let install = deps.bootstrap
  if (provider.ephemeralInstallDir) {
    const release = await resolveSandboxRelease({
      ...install,
      releaseChannel: sandbox.releaseChannel
    })
    install = { ...install, ...release }
  }
  const started = await provider.exec(
    providerMachineId,
    startServerRequest(
      sandbox.platform,
      install.serverEnvironment,
      provider.ephemeralInstallDir,
      install
    )
  )
  if (started.exitCode !== 0) throw new Error(`Codevisor didn't start: ${started.stderr.trim()}`)
}

const waitUntilOnline = async (deps: ManagerDeps, sandbox: Sandbox): Promise<void> => {
  const { clock } = deps.services.runtime
  const deadline = clock.now() + ONLINE_TIMEOUT_MS
  while (clock.now() < deadline) {
    const presences = await deps.account.presences()
    if (presences.some((presence) => presence.deviceId === sandbox.deviceId && presence.online))
      return
    await clock.sleep(ONLINE_POLL_MS)
  }
  throw new Error("it started but didn't come back online on your account")
}

const runningId = (sandbox: Sandbox, reason: "user" | "cleanup" = "user"): string => {
  const recovering = reason === "cleanup" && sandbox.state === "destroying"
  const available = sandbox.state === "ready" || recovering
  if (sandbox.providerMachineId === undefined || !available) {
    throw new SandboxFailure(409, `${sandbox.name} isn't set up yet`)
  }
  return sandbox.providerMachineId
}

export const snapshotsOf = (sandbox: Sandbox): ReadonlyArray<string> => [
  ...(sandbox.pausedSnapshot === undefined ? [] : [sandbox.pausedSnapshot]),
  ...(sandbox.leftoverSnapshots ?? [])
]

export const discardSnapshots = async (
  deps: ManagerDeps,
  sandbox: Sandbox,
  snapshots: ReadonlyArray<string>
): Promise<ReadonlyArray<string>> => {
  if (snapshots.length === 0) return []
  const discard = await connectFor(deps, sandbox).then(
    ({ provider }) => provider.pausing?.discard,
    () => undefined
  )
  if (discard === undefined) return snapshots
  const kept: string[] = []
  for (const snapshot of snapshots) {
    await discard(snapshot).catch(() => kept.push(snapshot))
  }
  if (kept.length < snapshots.length) {
    await deps.log(sandbox.id, [`Deleted ${snapshots.length - kept.length} paused snapshot(s)`])
  }
  return kept
}

export const discardLeftoverSnapshots = async (
  deps: ManagerDeps,
  sandbox: Sandbox
): Promise<Sandbox> => {
  const leftover = sandbox.leftoverSnapshots ?? []
  if (leftover.length === 0) return sandbox
  const kept = await discardSnapshots(deps, sandbox, leftover)
  if (kept.length === leftover.length) return sandbox
  const { leftoverSnapshots: _leftover, ...rest } = sandbox
  const cleaned = kept.length === 0 ? rest : { ...rest, leftoverSnapshots: kept }
  await deps.records.put(cleaned)
  return cleaned
}
