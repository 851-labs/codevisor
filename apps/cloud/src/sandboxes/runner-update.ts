import {
  resolveSandboxRelease,
  serverArchiveBase,
  updateRunnerRequest,
  type SandboxReleaseChannel
} from "@codevisor/sandboxes/core"

import { SandboxFailure } from "./errors.js"
import { connectFor, isoNow, type ManagerDeps } from "./manager-deps.js"
import type { StoredSandbox } from "./records.js"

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
  return { ...update, state: "failed" as const, message: "The runner update timed out. Try again." }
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

const observedRunner = async (deps: ManagerDeps, id: string, deviceId: string) => {
  const sandbox = await deps.records.existing(id)
  const { runner } = running(sandbox, deviceId)
  if (report(deps, sandbox)?.state === "draining") return sandbox
  const machines = await deps.account.presences("connected")
  const version = machines.find((item) => item.deviceId === deviceId && item.online)?.appVersion
  if (!version || !/^\d+\.\d+\.\d+(?:-alpha\.\d+)?$/.test(version)) return sandbox
  const archiveBase = serverArchiveBase(version)
  const completed = sandbox.runnerUpdate?.targetVersion === version
  if (runner.archiveBase === archiveBase && !completed) return sandbox

  const current = await deps.records.existing(id)
  if (
    current.deviceId !== deviceId ||
    current.runnerUpdate?.at !== sandbox.runnerUpdate?.at ||
    current.runner?.archiveBase !== runner.archiveBase
  )
    return current
  const { runnerUpdate, ...rest } = current
  const reconciled = {
    ...rest,
    runner: { ...runner, archiveBase },
    ...(!completed && runnerUpdate && { runnerUpdate })
  }
  await deps.records.put(reconciled)
  return reconciled
}

export const runnerUpdateInfo = async (
  deps: ManagerDeps,
  id: string,
  deviceId: string,
  channel: SandboxReleaseChannel
) => {
  const sandbox = await observedRunner(deps, id, deviceId)
  const { runner } = running(sandbox, deviceId)
  const currentVersion = versionOf(runner.archiveBase)
  const lastApply = report(deps, sandbox)
  let latestVersion = lastApply?.targetVersion
  if (lastApply?.state !== "draining" || !latestVersion) {
    latestVersion = (await releaseFor(deps, channel, runner)).version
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

type Exclusive = (id: string, work: () => Promise<unknown>, queued?: StoredSandbox) => Promise<void>

export const applyRunnerUpdate = async (
  deps: ManagerDeps,
  id: string,
  deviceId: string,
  channel: SandboxReleaseChannel,
  exclusively: Exclusive
) => {
  const sandbox = await observedRunner(deps, id, deviceId)
  const { runner, machineId } = running(sandbox, deviceId)
  const release = await releaseFor(deps, channel, runner)
  if (report(deps, sandbox)?.state === "draining")
    throw new SandboxFailure(409, "An update is already in progress")
  if (!newer(release.version, versionOf(runner.archiveBase))) return { accepted: false }

  const update = { state: "draining" as const, targetVersion: release.version, at: isoNow(deps) }
  const queued = { ...sandbox, runnerUpdate: update }
  await exclusively(
    id,
    async () => {
      let message = "Couldn’t update the runner. Try again."
      try {
        const { provider } = await connectFor(deps, sandbox)
        const online = (await deps.account.presences("connected")).some(
          (item) => item.deviceId === deviceId && item.online
        )
        if (!online || (await provider.status(machineId)).state !== "running")
          throw new Error("Runner is offline")
        const { live } = await deps.services.store.runnerActivity(deps.userId, deviceId)
        const result = await provider.exec(
          machineId,
          updateRunnerRequest(
            { ...release, harnessId: runner.harnessId },
            deviceId,
            !live,
            deps.bootstrap.serverEnvironment
          )
        )
        if (result.exitCode === 75)
          message = "This runner is busy. Try again when its chats finish."
        if (result.exitCode !== 0) throw new Error(message)
        await complete(deps, queued, release)
      } catch (cause) {
        await complete(deps, queued, undefined, message)
        throw cause
      }
    },
    queued
  )
  return { accepted: true, targetVersion: release.version, draining: true }
}

const complete = async (
  deps: ManagerDeps,
  queued: StoredSandbox,
  release?: Awaited<ReturnType<typeof releaseFor>>,
  message?: string
) => {
  const current = await deps.records.get(queued.id)
  if (
    !current?.runner ||
    !current.runnerUpdate ||
    current.deviceId !== queued.deviceId ||
    current.runnerUpdate.at !== queued.runnerUpdate?.at ||
    current.state !== "ready"
  )
    return
  const { runnerUpdate, ...rest } = current
  if (release) {
    const { archiveBase, managedServer } = release
    await deps.records.put({
      ...rest,
      runner: { ...current.runner, archiveBase, ...(managedServer && { managedServer }) }
    })
    return
  }
  await deps.records.put({
    ...rest,
    runnerUpdate: { ...runnerUpdate, state: "failed", message, at: isoNow(deps) }
  })
}
