import type {
  CreateSandboxRequest,
  RecordSandboxAgentRequest,
  Sandbox,
  WaitForSandboxResponse
} from "@codevisor/api"
import { planProvision } from "@codevisor/sandboxes/core"

import { acceptsSharedAccounts, syncRunningSandbox } from "./account-sync.js"
import {
  migratePausedArchive,
  queueArchiveCheck,
  type ArchiveCandidate
} from "./archive-migration.js"
import { messageOf, SandboxFailure } from "./errors.js"
import {
  CLOUD_CREATOR,
  connectFor,
  connectProfile,
  isoNow,
  recordWriter,
  type ManagerDeps
} from "./manager-deps.js"
import { isMoveDue, moveSandbox } from "./move.js"
import { newSandbox } from "./new-sandbox.js"
import { provision } from "./pipeline.js"
import { discardLeftoverSnapshots, startSandbox, stopSandbox } from "./power.js"
import { isStanding, type StoredSandbox } from "./records.js"
import { releaseChannelFor } from "./release-channel.js"
import { rememberProject } from "./remember-project.js"
import { confirmUnseen, removeSandbox, retryDeletionsOn } from "./retry-deletion.js"
import { canRecover, ensureRunner, repairRunner } from "./runner-recovery.js"
import { pinnedRunnerHarness, runnerNames } from "./runner-setup.js"
import { applyRunnerUpdate } from "./runner-update.js"
import {
  checkRunnerArchive,
  activeSandboxOn,
  checkpointActiveSandbox,
  cleanFailedProvision,
  destroySandbox,
  releaseUnplaced,
  resumeDestroy
} from "./teardown.js"
import { lostSandbox, tendLatest } from "./tend.js"
import { archivedOrigin, workspaceFor } from "./workspace-recovery.js"

export interface SandboxManager {
  readonly updateRunner: (
    id: string,
    deviceId: string,
    channel: "stable" | "alpha"
  ) => ReturnType<typeof applyRunnerUpdate>
  readonly checkpoint: (deviceId: string) => Promise<void>
  readonly workspaceDeleted: (deviceId: string, workspaceId: string) => Promise<void>
  readonly refreshAccounts: () => Promise<void>
  readonly create: (request: CreateSandboxRequest, startedBy?: string) => Promise<Sandbox>
  readonly start: (id: string) => Promise<Sandbox>
  readonly stop: (id: string) => Promise<Sandbox>
  readonly checkArchive: (id: string, candidate: ArchiveCandidate) => Promise<void>
  readonly archiveRunnerWorkspace: (
    id: string,
    deviceId: string,
    workspaceId: string
  ) => Promise<void>
  readonly destroy: (id: string, options?: { readonly discardsChats?: boolean }) => Promise<Sandbox>
  readonly resumeDestroy: (id: string) => Promise<void>
  readonly retry: (id: string) => Promise<Sandbox>
  readonly wait: (id: string, timeoutMs: number) => Promise<WaitForSandboxResponse>
  readonly chooseHarness: (id: string, harnessId: string) => Promise<Sandbox>
  readonly claimWorkspace: (id: string, workspaceId: string) => Promise<Sandbox>
  readonly recordAgent: (
    id: string,
    machineId: string,
    started: RecordSandboxAgentRequest
  ) => Promise<Sandbox>
  readonly recoverRunner: (id: string, deviceId: string) => Promise<void>
  readonly retryDeletions: (accountId: string) => Promise<void>
  readonly tend: () => Promise<void>
}

export const MAX_CLOUD_WAIT_MS = 50_000
const WAIT_POLL_MS = 1000
const SETTLED: ReadonlySet<Sandbox["state"]> = new Set(["ready", "failed", "archived"])

type Work = "exclusive" | "setup" | "checking" | "moving" | "wakeAfter" | "destroyAfter"
const busy = new Map<string, Work>()
const followUps: ReadonlySet<Work | undefined> = new Set(["moving", "wakeAfter", "destroyAfter"])
const interruptible: ReadonlySet<Work | undefined> = new Set(["setup", "checking", ...followUps])
const usersMoving = new Set<string>()

export const sandboxManager = (deps: ManagerDeps): SandboxManager => {
  const { runtime } = deps.services
  const key = (id: string) => `${deps.userId}\n${id}`
  const finish = async (id: string): Promise<void> => {
    try {
      const previous = busy.get(key(id))
      if (!followUps.has(previous)) return
      busy.set(key(id), "exclusive")
      const current = await deps.records.get(id)
      if (current?.state !== "ready" && current?.state !== "failed") return
      if (previous === "destroyAfter") await removeSandbox(deps, current)
      else if (current.power === "waking") await startSandbox(deps, current)
    } catch (cause) {
      await deps.log(id, [messageOf(cause)])
    } finally {
      busy.delete(key(id))
    }
  }
  const exclusively = async (
    id: string,
    work: () => Promise<unknown>,
    queued?: StoredSandbox | (() => Promise<void>)
  ): Promise<void> => {
    if (busy.has(key(id)))
      throw new SandboxFailure(409, "That sandbox is busy; try again in a moment")
    busy.set(key(id), queued ? "setup" : "exclusive")
    try {
      if (typeof queued === "function") await queued()
      else if (queued?.runner && queued.replacingDevice) {
        await deps.services.store.workspaces.beginReplacement(
          deps.userId,
          queued,
          runtime.clock.now()
        )
      } else if (queued?.runner && queued.restoreFrom) {
        await deps.services.store.workspaces.beginRestore(deps.userId, queued, runtime.clock.now())
      } else if (queued !== undefined) await deps.records.put(queued)
    } catch (cause) {
      busy.delete(key(id))
      throw cause
    }
    runtime.detach(
      work()
        .catch((cause: unknown) => deps.log(id, [messageOf(cause)]))
        .finally(() => finish(id))
    )
  }
  const moveInBackground = (id: string): void => {
    busy.set(key(id), "moving")
    usersMoving.add(deps.userId)
    runtime.detach(
      moveSandbox(deps, id)
        .catch((cause: unknown) => deps.log(id, [messageOf(cause)]))
        .finally(() => {
          usersMoving.delete(deps.userId)
          return finish(id)
        })
    )
  }
  const standing = async (id: string): Promise<StoredSandbox> => {
    const sandbox = await deps.records.existing(id)
    if (sandbox.createdOn !== CLOUD_CREATOR) {
      throw new SandboxFailure(409, `${sandbox.name} is managed by one of your Macs`)
    }
    return sandbox
  }

  const create = async (
    asked: CreateSandboxRequest,
    failed?: StoredSandbox,
    startedBy?: string
  ): Promise<Sandbox> => {
    const replacing = failed?.replacingDevice
    let request = asked
    let previousDeviceIds = failed?.previousDeviceIds
    let runner = replacing ? failed?.runner : undefined
    let cloudRecovery = failed?.cloudRecovery
    if (!replacing && asked.restoreFrom) {
      const saved = await deps.records.existing(asked.restoreFrom)
      request = await archivedOrigin(deps, asked, saved)
      previousDeviceIds = saved.previousDeviceIds
      runner = saved.runner
      cloudRecovery = saved.cloudRecovery
    }
    const profile = await deps.catalog.profile(request.profileId)
    if (profile === undefined)
      throw new SandboxFailure(404, `No sandbox profile ${request.profileId}`)
    const { provider, options } = await connectProfile(deps, profile)
    const releaseChannel = await releaseChannelFor(deps, request.releaseChannel, startedBy)
    const plan = await planProvision(provider, options, releaseChannel)
    const id = request.id?.toLowerCase() ?? runtime.newId()
    if (failed === undefined && (await deps.records.get(id)) !== undefined) {
      throw new SandboxFailure(409, `A sandbox ${id} already exists`)
    }
    const sandbox = newSandbox(deps, {
      id,
      profile,
      plan,
      releaseChannel,
      request,
      replacing,
      runner,
      cloudRecovery,
      previousDeviceIds,
      agentId: failed?.agentId
    })
    const queued = {
      ...sandbox,
      ...(failed?.providerMachineId === undefined
        ? {}
        : { providerMachineId: failed.providerMachineId }),
      ...(failed?.deviceId === undefined ? {} : { deviceId: failed.deviceId })
    }
    await exclusively(
      id,
      async () => {
        if (failed !== undefined) {
          const record = recordWriter(deps, queued)
          try {
            await releaseUnplaced(deps, failed)
            await record.replace(sandbox)
          } catch (cause) {
            const current = await deps.records.existing(id)
            if (current.setupOwner === queued.setupOwner && current.cancelled) {
              const { setupOwner: _owner, ...cancelled } = current
              await record.replace({ ...cancelled, state: "failed" })
              await cleanFailedProvision(deps, await deps.records.existing(id))
              return
            }
            await record.replace({ ...failed, error: messageOf(cause) })
            throw cause
          }
        }
        await provision(deps, sandbox)
      },
      queued
    )
    return queued
  }

  const replaceLost = async (lost: StoredSandbox) => {
    if (!lost.profileId || busy.has(key(lost.id))) return
    const current = await deps.records.get(lost.id)
    if (current?.state !== "ready" || current.power || current.deviceId !== lost.replacingDevice)
      return
    await create({ ...lost, profileId: lost.profileId }, lost).catch((cause: unknown) =>
      deps.log(lost.id, [messageOf(cause)])
    )
  }

  const destroy: SandboxManager["destroy"] = async (id, { discardsChats = false } = {}) => {
    let sandbox = await standing(id)
    if (sandbox.discardsChats && sandbox.state === "destroying") return sandbox
    if (sandbox.provisionId && sandbox.state !== "failed") {
      if (await deps.services.store.cancelProvision(deps.userId, id, sandbox.provisionId))
        return { ...sandbox, state: "destroying" }
      sandbox = await standing(id)
    }
    if (sandbox.state === "archived") {
      await destroySandbox(deps, sandbox)
      return sandbox
    }
    if (discardsChats) {
      sandbox = { ...sandbox, discardsChats: true }
      await deps.records.put(sandbox)
    }
    const active = busy.get(key(id))
    if (interruptible.has(active)) {
      busy.set(key(id), "destroyAfter")
      return { ...sandbox, state: "destroying" }
    }
    await confirmUnseen(deps, sandbox)
    await exclusively(id, () => removeSandbox(deps, sandbox))
    return { ...sandbox, state: "destroying" }
  }

  return {
    create: (request, startedBy) => create(request, undefined, startedBy),
    updateRunner: (id, deviceId, channel) =>
      applyRunnerUpdate(deps, id, deviceId, channel, exclusively),
    refreshAccounts: async () => {
      for (const sandbox of await deps.records.list()) {
        if (sandbox.createdOn !== CLOUD_CREATOR || busy.has(key(sandbox.id))) continue
        if (!acceptsSharedAccounts(sandbox)) continue
        await exclusively(sandbox.id, () => syncRunningSandbox(deps, sandbox.id))
      }
    },
    checkpoint: async (deviceId) => {
      const sandbox = await activeSandboxOn(deps, deviceId)
      if (!sandbox || busy.has(key(sandbox.id))) return
      busy.set(key(sandbox.id), "checking")
      try {
        await checkpointActiveSandbox(deps, sandbox)
      } finally {
        await finish(sandbox.id)
      }
    },
    workspaceDeleted: async (deviceId, workspaceId) => {
      const sandbox = await activeSandboxOn(deps, deviceId)
      if (sandbox?.workspaceId !== workspaceId.toLowerCase() || sandbox.discardsChats) return
      await destroy(sandbox.id, { discardsChats: true })
    },
    start: async (id) => {
      let sandbox = await standing(id)
      if (sandbox.power === undefined && (!sandbox.runner || sandbox.state !== "ready"))
        return sandbox
      const active = busy.get(key(id))
      if (active === "moving" || active === "wakeAfter") {
        busy.set(key(id), "wakeAfter")
        await deps.services.store.moves.askToWake(deps.userId, id)
        return { ...sandbox, power: "waking" }
      }
      if (
        (sandbox.runner || sandbox.checkpointAt !== undefined) &&
        !sandbox.pausedSnapshot &&
        sandbox.providerMachineId
      ) {
        const { provider } = await connectFor(deps, sandbox)
        const status = await provider.status(sandbox.providerMachineId)
        if (status.state === "running") await ensureRunner(deps, sandbox, provider)
        if (status.state === "gone") {
          const lost = await lostSandbox(deps, sandbox)
          if (lost?.replacingDevice && (lost.runner || lost.restoreFrom === id)) sandbox = lost
        }
      }
      if (sandbox.power === undefined) return sandbox
      if (
        sandbox.replacingDevice &&
        (sandbox.runner || sandbox.restoreFrom === id) &&
        sandbox.profileId
      ) {
        return create({ ...sandbox, profileId: sandbox.profileId }, sandbox)
      }
      await exclusively(id, () => startSandbox(deps, sandbox))
      const { error: _previousError, ...waking } = sandbox
      return { ...waking, power: "waking" }
    },
    stop: async (id) => {
      const sandbox = await standing(id)
      if (sandbox.power !== undefined) return sandbox
      const { provider } = await connectFor(deps, sandbox)
      const refusal = provider.pausing?.refusal
      if (refusal !== undefined) throw new SandboxFailure(409, refusal)

      await exclusively(id, () => stopSandbox(deps, sandbox))
      return sandbox
    },
    checkArchive: async (id, candidate) => {
      if (busy.has(key(id))) throw new SandboxFailure(409, "That sandbox is busy")
      busy.set(key(id), "exclusive")
      try {
        await queueArchiveCheck(deps, await standing(id), candidate)
      } finally {
        busy.delete(key(id))
      }
    },
    archiveRunnerWorkspace: async (id, deviceId, workspaceId) => {
      const sandbox = await standing(id)
      await checkRunnerArchive(deps, sandbox, deviceId, workspaceId)
      await exclusively(id, () => destroySandbox(deps, sandbox))
    },
    destroy,
    resumeDestroy: async (id) => {
      const sandbox = await deps.records.existing(id)
      if (sandbox?.state !== "destroying") return
      await exclusively(id, () => resumeDestroy(deps, sandbox))
    },
    retry: async (id) => {
      const failed = await standing(id)
      if (failed.state !== "failed") throw new SandboxFailure(409, `${failed.name} hasn't failed`)
      if (failed.profileId === undefined) {
        throw new SandboxFailure(409, `${failed.name} has no profile to start from again`)
      }
      return create({ ...failed, profileId: failed.profileId }, failed)
    },
    wait: async (id, timeoutMs) => {
      const deadline = runtime.clock.now() + Math.min(timeoutMs, MAX_CLOUD_WAIT_MS)
      for (;;) {
        const sandbox = await deps.records.existing(id)
        if (SETTLED.has(sandbox.state)) return { ...sandbox, timedOut: false }
        const left = deadline - runtime.clock.now()
        if (left <= 0) return { ...sandbox, timedOut: true }
        await runtime.clock.sleep(Math.min(WAIT_POLL_MS, left))
      }
    },
    chooseHarness: async (id, harnessId) => {
      const current = await standing(id)
      if (current.runner) {
        const pinned = pinnedRunnerHarness(current)
        if (harnessId !== pinned)
          throw new SandboxFailure(409, `This runner is assigned to ${runnerNames[pinned]}`)
        return current
      }
      await deps.services.store.setups.chooseHarness(deps.userId, id, harnessId)
      return standing(id)
    },
    recordAgent: async (id, machineId, started) => {
      const sandbox = await standing(id)
      if (sandbox.agent?.createdByAgentMachineId !== machineId) {
        throw new SandboxFailure(403, `${sandbox.name}'s agent starts from another machine`)
      }
      if (sandbox.agentId === started.agentId) return sandbox
      if (sandbox.state !== "ready" || sandbox.agentId !== undefined) {
        throw new SandboxFailure(409, `${sandbox.name} already has its agent`)
      }
      const recorded: Sandbox = {
        ...sandbox,
        agentId: started.agentId,
        ...(started.workspaceId === undefined
          ? {}
          : { workspaceId: started.workspaceId.toLowerCase(), workspaceOpenedAt: isoNow(deps) })
      }
      await deps.records.put(recorded)
      return recorded
    },
    claimWorkspace: async (id, workspaceId) => {
      const sandbox = await standing(id)
      const wanted = workspaceId.toLowerCase()
      if (sandbox.workspaceId === wanted) {
        await workspaceFor(deps, sandbox)
        return sandbox
      }
      if (sandbox.state !== "ready" || sandbox.workspaceId !== undefined) {
        throw new SandboxFailure(409, `${sandbox.name} can't move to another workspace`)
      }
      const claimed = { ...sandbox, workspaceId: wanted }
      await workspaceFor(deps, claimed)
      await deps.records.put(claimed)
      return claimed
    },
    recoverRunner: async (id, deviceId) => {
      if (busy.has(key(id))) return
      const sandbox = await standing(id)
      if (!canRecover(sandbox, deviceId) || !sandbox.providerMachineId) return
      const { provider } = await connectFor(deps, sandbox)
      const { state } = await provider.status(sandbox.providerMachineId)
      if (state === "running") return repairRunner(deps, sandbox, provider)
      if (state !== "gone") return
      const lost = await lostSandbox(deps, sandbox)
      if (
        !lost?.replacingDevice ||
        !(await deps.services.store.runnerActivity(deps.userId, deviceId)).live
      )
        return
      await replaceLost(lost)
    },
    retryDeletions: (accountId) => retryDeletionsOn(deps, accountId, exclusively),
    tend: async () => {
      for (const listed of await deps.records.list()) {
        let sandbox = await rememberProject(deps, listed)
        if (listed.createdOn === CLOUD_CREATOR && !busy.has(key(listed.id))) {
          if (listed.setupOwner && listed.provisionId) {
            const claimed = await deps.records.claimSetup(
              listed.id,
              listed.setupOwner,
              runtime.newId()
            )
            if (claimed?.setupOwner && claimed.provisionId) {
              const setup = {
                ...claimed,
                setupOwner: claimed.setupOwner,
                provisionId: claimed.provisionId
              }
              await exclusively(listed.id, () => provision(deps, setup, true))
            }
            continue
          }
          if (listed.state === "failed" && listed.provisionId) {
            await exclusively(listed.id, () => cleanFailedProvision(deps, listed))
            continue
          }
          sandbox = await discardLeftoverSnapshots(deps, listed)
        }
        if (
          !isStanding(sandbox) ||
          sandbox.createdOn !== CLOUD_CREATOR ||
          busy.has(key(sandbox.id))
        ) {
          continue
        }
        const canMove = !usersMoving.has(deps.userId) && !sandbox.deletion
        if (canMove && (await isMoveDue(deps, sandbox).catch(() => false))) {
          moveInBackground(sandbox.id)
          continue
        }
        if (sandbox.archiveMigration?.state === "pending" && !sandbox.destroyWaitsForDevice) {
          if (
            sandbox.state === "ready" &&
            sandbox.archiveMigration.retryAt <= runtime.clock.now()
          ) {
            await exclusively(sandbox.id, async () =>
              migratePausedArchive(deps, await standing(sandbox.id))
            )
          }
          continue
        }
        busy.set(key(sandbox.id), "checking")
        const lost = await tendLatest(deps, sandbox.id)
          .catch((cause: unknown) =>
            deps.log(sandbox.id, [`Checking on it failed: ${messageOf(cause)}`])
          )
          .finally(() => finish(sandbox.id))
        if (lost) await replaceLost(lost)
      }
    }
  }
}
