import {
  resolveSandboxRelease,
  serverArchiveBase,
  type SandboxReleaseChannel
} from "@codevisor/sandboxes/core"

import { SandboxFailure } from "./errors.js"
import { isoNow, type ManagerDeps } from "./manager-deps.js"
import type { StoredSandbox } from "./records.js"
import { installRunner } from "./runner-install.js"

const updateDeadlineMs = 11 * 60_000
const versionPattern = /\/v(\d+\.\d+\.\d+(?:-alpha\.\d+)?)$/

const versionOf = (base: string) => {
  const version = versionPattern.exec(base)?.[1]
  if (!version) throw new SandboxFailure(409, "Unknown runner version")
  return version
}

const running = (sandbox: StoredSandbox, deviceId: string) => {
  if (
    !sandbox.runner ||
    sandbox.platform !== "linux" ||
    sandbox.createdOn !== "codevisor-cloud" ||
    sandbox.deviceId !== deviceId ||
    !sandbox.providerMachineId ||
    sandbox.state !== "ready" ||
    sandbox.power !== undefined ||
    sandbox.cancelled
  )
    throw new SandboxFailure(409, "This runner is no longer running on that sandbox")
  return { runner: sandbox.runner, machineId: sandbox.providerMachineId }
}

const report = (deps: ManagerDeps, sandbox: StoredSandbox) => {
  const update = sandbox.runnerUpdate
  if (!update || update.state !== "draining") return update
  if (deps.services.runtime.clock.now() - Date.parse(update.at) < updateDeadlineMs) return update
  return {
    ...update,
    state: "failed" as const,
    message:
      "Couldn’t confirm the new runner version before the timeout. Check the sandbox and try again."
  }
}

const newer = (latest: string, current: string) => {
  const [version, alpha] = latest.split("-alpha.")
  const [installed, prior] = current.split("-alpha.")
  const order = version!.localeCompare(installed!, "en", { numeric: true })
  if (order !== 0) return order > 0
  if (prior === undefined) return false
  return alpha === undefined || Number(alpha) > Number(prior)
}

const releaseFor = async (
  deps: ManagerDeps,
  channel: SandboxReleaseChannel,
  runner: NonNullable<StoredSandbox["runner"]>
) => {
  const release = await resolveSandboxRelease(
    { ...deps.bootstrap, releaseChannel: channel },
    { runner: true }
  )
  const archiveBase = release.runnerArchiveBase
  if (!release.managedServer && (runner.managedServer || runner.harnessId === "claude-code"))
    throw new SandboxFailure(503, "This release does not include the managed server")
  if (!archiveBase) throw new SandboxFailure(503, "No compatible runner release is available")
  return { archiveBase, version: versionOf(archiveBase), managedServer: release.managedServer }
}

const isReleaseNameOf = (reported: string, installed: string) =>
  reported !== installed && reported === installed.replace(/-alpha\.\d+$/, "")

const observedRunner = async (deps: ManagerDeps, id: string, deviceId: string) => {
  const sandbox = await deps.records.existing(id)
  const { runner } = running(sandbox, deviceId)
  const machines = await deps.account.presences("connected").catch(() => [])
  const version = machines.find((item) => item.deviceId === deviceId && item.online)?.appVersion
  if (!version || !/^\d+\.\d+\.\d+(?:-alpha\.\d+)?$/.test(version)) return sandbox
  const { runnerUpdate, ...rest } = sandbox
  const completed = runnerUpdate?.targetVersion === version
  if (!completed && isReleaseNameOf(version, versionOf(runner.archiveBase))) return sandbox
  if (!completed && (runnerUpdate || runner.archiveBase === serverArchiveBase(version)))
    return sandbox
  const reconciled = {
    ...rest,
    runner: {
      ...runner,
      archiveBase: serverArchiveBase(version),
      ...(runnerUpdate?.managedServer && { managedServer: true as const })
    }
  }
  if (await replace(deps, sandbox, reconciled)) return reconciled
  return deps.records.existing(id)
}

const replace = (deps: ManagerDeps, before: StoredSandbox, after: StoredSandbox) =>
  deps.services.store.replaceRecord(deps.userId, before.id, before, after)

export const runnerUpdateInfo = async (
  deps: ManagerDeps,
  id: string,
  deviceId: string,
  channel: SandboxReleaseChannel
) => {
  const sandbox = await observedRunner(deps, id, deviceId)
  const { runner } = running(sandbox, deviceId)
  const currentVersion = versionOf(runner.archiveBase)
  const update = report(deps, sandbox)
  const lastApply = update && {
    state: update.state,
    at: update.at,
    targetVersion: update.targetVersion,
    message: update.message
  }
  let latestVersion = lastApply?.targetVersion
  if (lastApply?.state !== "draining" || !latestVersion) {
    try {
      latestVersion = (await releaseFor(deps, channel, runner)).version
    } catch (cause) {
      if (!latestVersion) throw cause
    }
  }
  return {
    currentVersion,
    latestVersion,
    channel,
    updateAvailable: newer(latestVersion, currentVersion),
    migrationState: "idle",
    checkedAt: isoNow(deps),
    lastApply
  }
}

type Exclusive = (
  id: string,
  work: () => Promise<unknown>,
  claim: () => Promise<void>
) => Promise<void>

const receipt = (targetVersion: string) => ({ accepted: true, targetVersion, draining: true })
const starting = new Map<string, ReturnType<typeof start>>()

export const applyRunnerUpdate = (
  deps: ManagerDeps,
  id: string,
  deviceId: string,
  channel: SandboxReleaseChannel,
  exclusively: Exclusive
) => {
  const key = JSON.stringify([deps.userId, id, deviceId])
  const pending = starting.get(key)
  if (pending) return pending
  const task = start(deps, id, deviceId, channel, exclusively).finally(() => starting.delete(key))
  starting.set(key, task)
  return task
}

const start = async (
  deps: ManagerDeps,
  id: string,
  deviceId: string,
  channel: SandboxReleaseChannel,
  exclusively: Exclusive
) => {
  const sandbox = await observedRunner(deps, id, deviceId)
  const { runner, machineId } = running(sandbox, deviceId)
  const active = report(deps, sandbox)
  if (active?.state === "draining") return receipt(active.targetVersion)
  const release = await releaseFor(deps, channel, runner)
  if (!newer(release.version, versionOf(runner.archiveBase))) return { accepted: false }

  const update = {
    state: "draining" as const,
    targetVersion: release.version,
    at: isoNow(deps),
    attempt: deps.services.runtime.newId(),
    message: "Updating the sandbox runner…",
    ...(release.managedServer && { managedServer: true as const })
  }
  const claim = async () => {
    if (!(await replace(deps, sandbox, { ...sandbox, runnerUpdate: update })))
      throw new SandboxFailure(409, "The sandbox changed. Check for updates again.")
  }
  const work = async () => {
    const outcome = await installRunner(deps, sandbox, machineId, deviceId, {
      ...release,
      harnessId: runner.harnessId
    })
    const current = await deps.records.get(id)
    if (
      !current ||
      current.runnerUpdate?.attempt !== update.attempt ||
      current.deviceId !== deviceId ||
      current.providerMachineId !== machineId ||
      current.state !== "ready" ||
      !current.runner
    )
      return
    const { runnerUpdate, ...rest } = current
    if (outcome.state === "installed") {
      const { archiveBase, managedServer } = release
      await replace(deps, current, {
        ...rest,
        runner: { ...current.runner, archiveBase, ...(managedServer && { managedServer }) }
      })
      return
    }
    await replace(deps, current, { ...rest, runnerUpdate: { ...runnerUpdate, ...outcome } })
    await deps.log(id, [outcome.message])
  }
  try {
    await exclusively(id, work, claim)
  } catch (cause) {
    const current = await deps.records.existing(id)
    running(current, deviceId)
    const joined = report(deps, current)
    if (joined?.state === "draining") return receipt(joined.targetVersion)
    throw cause
  }
  return receipt(release.version)
}
