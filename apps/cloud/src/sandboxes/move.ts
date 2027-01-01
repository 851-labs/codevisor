import {
  forgetFilesRequest,
  SandboxProviderError,
  type SandboxProvider
} from "@codevisor/sandboxes/core"

import { messageOf } from "./errors.js"
import {
  connectFor,
  connectWithOptions,
  SANDBOX_OWNER_TAG,
  type ManagerDeps
} from "./manager-deps.js"
import { MOVE_HEARTBEAT_MS, type MoveLease } from "./move-lease.js"
import { nextStep, type MoveJob } from "./move-steps.js"
import type { SandboxMove, StoredSandbox } from "./records.js"

const RETRY_AFTER_MS = 60 * 60 * 1000
const RETRY_AFTER_WAKE_MS = 4 * RETRY_AFTER_MS
const OTHER_WORKER_POLL_MS = 3000

export type SandboxHome = Pick<StoredSandbox, "providerMachineId" | "move">

export const waitsToMove = (deps: ManagerDeps, { move }: StoredSandbox): boolean =>
  move !== undefined &&
  move.state !== "moved" &&
  (move.retryAt ?? 0) > deps.services.runtime.clock.now()

export const isMoveDue = async (deps: ManagerDeps, listed: StoredSandbox): Promise<boolean> => {
  if (!isResting(listed) || waitsToMove(deps, listed)) return false

  const { moving } = (await connectFor(deps, listed)).provider
  if (moving?.isNeeded(listed) !== true) return false

  const sandbox = await deps.records.existing(listed.id)
  return isResting(sandbox) && !waitsToMove(deps, sandbox) && moving.isNeeded(sandbox)
}

const isResting = ({ state, power, move }: StoredSandbox): boolean => {
  if (state !== "ready") return false
  return power === "paused" || (power === "waking" && move !== undefined)
}

export const moveSandbox = async (deps: ManagerDeps, id: string): Promise<boolean> => {
  const lease = { userId: deps.userId, id, owner: deps.services.runtime.newId() }
  const claimed = await deps.records.claimMove(id, lease.owner)
  if (claimed === undefined) return false

  const heartbeat = setInterval(() => {
    void deps.services.store.moves
      .renew(lease)
      .catch((cause: unknown) => console.error("Could not renew a sandbox move", messageOf(cause)))
  }, MOVE_HEARTBEAT_MS)
  try {
    await finishMove(deps, lease, claimed)
  } catch (cause) {
    await deps.log(id, [`Moving ${claimed.name} failed: ${messageOf(cause)}`])
    await postpone(deps, lease, cause)
  } finally {
    clearInterval(heartbeat)
  }
  return true
}

const finishMove = async (
  deps: ManagerDeps,
  lease: MoveLease,
  sandbox: StoredSandbox
): Promise<void> => {
  const job = await moveJob(deps, lease, sandbox)
  await job.log(
    `Moving ${sandbox.name} to the new version of ${job.provider.definition.displayName}`
  )

  let move: SandboxMove = sandbox.move ?? { state: "listing" }
  while (move.state !== "moved") {
    await job.stillOwns()
    const next = await nextStep(job, move)
    await job.save(next)
    move = next.move
  }
  await job.log(`Moved ${sandbox.name}. All its files are identical.`)
}

const moveJob = async (
  deps: ManagerDeps,
  lease: MoveLease,
  sandbox: StoredSandbox
): Promise<MoveJob> => {
  const { provider, options } = await connectWithOptions(deps, sandbox)
  const { moving, pausing } = provider
  const original = sandbox.providerMachineId
  if (moving === undefined || pausing === undefined || original === undefined)
    throw new Error(`${sandbox.name} can’t be moved`)

  return {
    provider,
    moving,
    pausing,
    original,
    options,
    spec: { name: sandbox.name, tags: { owner: SANDBOX_OWNER_TAG, machine: sandbox.id } },
    clock: deps.services.runtime.clock,
    log: (line) => deps.log(sandbox.id, [line]),
    stillOwns: () => deps.services.store.moves.renew(lease),
    isWanted: async () => (await deps.records.existing(sandbox.id)).power === "waking",
    save: ({ move, ...home }) =>
      deps.services.store.moves.save(lease, { ...home, move: ownedBy(lease, move) })
  }
}

const ownedBy = ({ owner }: MoveLease, move: SandboxMove): SandboxMove =>
  move.state === "moved" ? move : { ...move, owner }

const postpone = async (deps: ManagerDeps, lease: MoveLease, cause: unknown): Promise<void> => {
  const sandbox = await deps.records.existing(lease.id)
  const { move, power } = sandbox
  if (move === undefined || move.state === "moved" || move.owner !== lease.owner) return

  const { moves } = deps.services.store
  const now = deps.services.runtime.clock.now()
  if (power === "waking") {
    await dropCopyOf(deps, sandbox)
    await moves.save(lease, { move: { state: "listing", retryAt: now + RETRY_AFTER_WAKE_MS } })
    return
  }
  const { owner: _released, ...rest } = move
  await moves.save(lease, {
    move: { ...rest, retryAt: now + RETRY_AFTER_MS },
    ...(cause instanceof SandboxProviderError ? { error: cause.message } : {})
  })
}

const dropCopyOf = async (deps: ManagerDeps, sandbox: StoredSandbox): Promise<void> => {
  if (sandbox.move?.state !== "comparing") return
  const { provider } = await connectFor(deps, sandbox)
  await provider.destroy(sandbox.move.copy)
}

export const settleMove = async (
  deps: ManagerDeps,
  provider: SandboxProvider,
  id: string
): Promise<SandboxHome> => {
  for (;;) {
    const sandbox = await withoutLostCopy(deps, provider, await deps.records.existing(id))
    if (!mustMoveFirst(deps, provider, sandbox)) return homeOf(sandbox)

    const wasOurs = await moveSandbox(deps, id)
    if (!wasOurs) await deps.services.runtime.clock.sleep(OTHER_WORKER_POLL_MS)
  }
}

const mustMoveFirst = (
  deps: ManagerDeps,
  { moving }: SandboxProvider,
  sandbox: StoredSandbox
): boolean => {
  if (sandbox.power === undefined || moving?.isNeeded(sandbox) !== true) return false
  const staysOnOriginal = sandbox.move?.state === "listing" && waitsToMove(deps, sandbox)
  return !staysOnOriginal
}

const homeOf = ({ providerMachineId, move }: StoredSandbox): SandboxHome => ({
  ...(providerMachineId === undefined ? {} : { providerMachineId }),
  ...(move === undefined ? {} : { move })
})

const withoutLostCopy = async (
  deps: ManagerDeps,
  provider: SandboxProvider,
  sandbox: StoredSandbox
): Promise<StoredSandbox> => {
  const { move, providerMachineId } = sandbox
  if (move?.state !== "moved" || providerMachineId === undefined) return sandbox
  if ((await provider.status(providerMachineId)).state !== "gone") return sandbox

  const restored: StoredSandbox = {
    ...sandbox,
    providerMachineId: move.original,
    move: { state: "listing" }
  }
  await deps.records.put(restored)
  return restored
}

export const dropOriginal = async (
  deps: ManagerDeps,
  provider: SandboxProvider,
  sandbox: StoredSandbox
): Promise<StoredSandbox> => {
  const { move, ...settled } = sandbox
  if (move?.state !== "moved" || settled.providerMachineId === undefined) return sandbox
  try {
    await provider.destroy(move.original)
    await provider.exec(settled.providerMachineId, forgetFilesRequest())
    return settled
  } catch (cause) {
    await deps.log(sandbox.id, [`Deleting the original will be retried: ${messageOf(cause)}`])
    return sandbox
  }
}

export const destroyMachines = async (
  deps: ManagerDeps,
  provider: SandboxProvider,
  { id, move, providerMachineId }: StoredSandbox
): Promise<void> => {
  const spare = spareMachine(move)
  if (spare !== undefined) {
    await provider
      .destroy(spare)
      .catch((cause: unknown) =>
        deps.log(id, [`${provider.definition.displayName} kept a copy: ${messageOf(cause)}`])
      )
  }
  if (providerMachineId !== undefined) await provider.destroy(providerMachineId)
}

const spareMachine = (move: SandboxMove | undefined): string | undefined => {
  if (move?.state === "moved") return move.original
  if (move?.state === "comparing") return move.copy
  return undefined
}
