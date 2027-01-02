import type { MachineStorage, StorageMove } from "@codevisor/api"
import {
  diskHolding,
  homeDiskId,
  isFreeForStorage,
  previousFolder,
  storagePlace,
  type StorageDisk
} from "@codevisor/worktrees"

import type { PauseForMove } from "../paused-turns.js"
import type { RestartCoordinator } from "../restart-drain.js"
import { failureMessage, HttpFailure } from "../server-http.js"
import type { StorageFiles } from "./storage-files.js"
import type { StorageJournal, StorageMoveRecord } from "./storage-journal.js"
import { notEnoughSpace, outOfSpace } from "./storage-space.js"

export interface StorageMover {
  readonly state: () => Promise<MachineStorage>
  readonly move: (diskId: string) => Promise<void>
  readonly cancel: () => Promise<void>
  readonly resume: () => void
  readonly holdsChats: () => boolean
  readonly close: () => Promise<void>
}

export interface StorageMoverDeps {
  readonly root: string
  readonly files: StorageFiles
  readonly journal: StorageJournal
  readonly disks: () => Promise<ReadonlyArray<StorageDisk>>
  readonly restart: Pick<RestartCoordinator, "begin" | "cancel" | "extendGrace">
  readonly whileRunnerStopped: <A>(work: () => Promise<A>) => Promise<A>
  readonly explainPause: (move: PauseForMove) => void
  readonly untilQuiet: (signal: AbortSignal) => Promise<void>
  readonly log: (line: string) => void
}

type MoverState =
  | { readonly kind: "idle"; readonly failure?: string }
  | {
      readonly kind: "copying"
      readonly record: StorageMoveRecord
      readonly stopping: AbortController
      readonly copiedBytes: number
      readonly totalBytes: number
    }
  | { readonly kind: "switching" | "cleaning"; readonly record: StorageMoveRecord }

type StopReason = "cancelled" | "closing"

const graceExtensionMs = 60_000

const moveRecord = (disk: StorageDisk, previous: string): StorageMoveRecord => ({
  diskId: disk.id,
  diskName: disk.name,
  destination: disk.folder,
  previous
})

const disconnected = (record: StorageMoveRecord): string => `“${record.diskName}” was disconnected.`

const moveOf = (state: MoverState): StorageMove | undefined => {
  if (state.kind === "idle") return undefined
  if (state.kind !== "copying") {
    return { state: state.kind, diskId: state.record.diskId, copiedBytes: 0, totalBytes: 0 }
  }
  const { record, copiedBytes, totalBytes } = state
  return { state: "copying", diskId: record.diskId, copiedBytes, totalBytes }
}

export const makeStorageMover = (deps: StorageMoverDeps): StorageMover => {
  const { root, files, journal, restart, log } = deps

  let state: MoverState = { kind: "idle" }
  let running: Promise<void> = Promise.resolve()
  const current = (): MoverState => state

  const place = () => storagePlace(root)
  const hasArrived = (record: StorageMoveRecord): boolean => place().folder === record.destination

  const describe = async (): Promise<MachineStorage> => {
    const disks = await deps.disks()
    const holding = diskHolding(place(), disks)
    const isListed = disks.some((disk) => disk.id === holding.id)
    const move = moveOf(current())
    const now = current()
    return {
      diskId: holding.id,
      connected: place().connected,
      disks: isListed ? disks : [...disks, holding],
      ...(move === undefined ? {} : { move }),
      ...(now.kind === "idle" && now.failure !== undefined ? { failure: now.failure } : {})
    }
  }

  const start = (record: StorageMoveRecord): void => {
    const stopping = new AbortController()
    state = { kind: "copying", record, stopping, copiedBytes: 0, totalBytes: 0 }
    running = run(record, stopping.signal)
  }

  const run = async (record: StorageMoveRecord, signal: AbortSignal): Promise<void> => {
    try {
      const trustBefore = await copyAhead(record, signal)
      await switchOver(record, trustBefore, signal)
      await clean(record)
    } catch (cause) {
      if (signal.reason === "closing") return
      if (hasArrived(record)) return clean(record)
      if (signal.aborted) return giveUp(record, undefined)
      await giveUp(record, await reasonFor(record, cause))
    }
  }

  const reasonFor = async (record: StorageMoveRecord, cause: unknown): Promise<string> => {
    log(`Moving files to ${record.destination} failed: ${failureMessage(cause)}`)
    if (!(await isPlugged(record))) return disconnected(record)
    return outOfSpace(cause, record.diskName) ?? failureMessage(cause)
  }

  const isPlugged = async (record: StorageMoveRecord): Promise<boolean> =>
    (await deps.disks()).some((disk) => disk.id === record.diskId)

  const assertPlugged = async (record: StorageMoveRecord): Promise<void> => {
    if (!(await isPlugged(record))) throw new Error(disconnected(record))
  }

  const copyAhead = async (record: StorageMoveRecord, signal: AbortSignal): Promise<number> => {
    await prepare(record, signal)

    const firstMark = await files.mark()
    const trusted = record.trustBefore ?? firstMark
    journal.write({ ...record, trustBefore: trusted })
    await files.copy({
      destination: record.destination,
      trustBefore: trusted,
      signal,
      onBytes: progressed
    })
    await assertPlugged(record)

    const secondMark = await files.mark()
    journal.write({ ...record, trustBefore: firstMark })
    await files.copy({ destination: record.destination, trustBefore: firstMark, signal })
    await assertPlugged(record)
    return secondMark
  }

  const removeEarlierLeftovers = async (): Promise<void> => {
    const earlier = journal.read()
    if (earlier !== undefined && hasArrived(earlier)) await files.removePrevious(earlier.previous)
  }

  const prepare = async (record: StorageMoveRecord, signal: AbortSignal): Promise<void> => {
    if (!place().connected) throw new Error("The disk holding your files is disconnected.")
    await removeEarlierLeftovers()

    const totalBytes = await files.measure(signal)
    if (state.kind === "copying") state = { ...state, totalBytes }

    const disk = (await deps.disks()).find((candidate) => candidate.id === record.diskId)
    if (disk === undefined) throw new Error(disconnected(record))
    if (record.trustBefore !== undefined) return

    await files.discard(record.destination)
    const refusal = notEnoughSpace(disk, totalBytes)
    if (refusal !== undefined) throw new Error(refusal)
  }

  const progressed = (bytes: number): void => {
    if (state.kind !== "copying") return
    state = { ...state, copiedBytes: Math.min(bytes, state.totalBytes) }
  }

  const switchOver = async (
    record: StorageMoveRecord,
    trustBefore: number,
    signal: AbortSignal
  ): Promise<void> => {
    await deps.untilQuiet(signal)
    signal.throwIfAborted()
    state = { kind: "switching", record }

    const from = place().folder
    const grace = setInterval(restart.extendGrace, graceExtensionMs)
    try {
      const paused = await restart.begin()
      if (paused.state !== "drained") throw new Error("Your chats couldn’t be paused. Try again.")
      await deps.whileRunnerStopped(() =>
        files.switchTo(record.destination, trustBefore, () => assertPlugged(record))
      )
    } finally {
      clearInterval(grace)
      const to = record.destination
      deps.explainPause({ root, from, to, completed: hasArrived(record) })
      await restart.cancel()
    }
  }

  const clean = async (record: StorageMoveRecord): Promise<void> => {
    state = { kind: "cleaning", record }
    try {
      await files.removePrevious(record.previous)
      journal.clear()
      state = { kind: "idle" }
    } catch (cause) {
      log(`Removing ${record.previous} failed: ${failureMessage(cause)}`)
      state = { kind: "idle", failure: `Couldn’t remove the old files at ${record.previous}.` }
    }
  }

  const giveUp = async (record: StorageMoveRecord, failure: string | undefined): Promise<void> => {
    await files.discard(record.destination).catch(() => undefined)
    journal.clear()
    state = { kind: "idle", ...(failure === undefined ? {} : { failure }) }
  }

  const stop = async (reason: StopReason): Promise<void> => {
    if (state.kind === "copying") state.stopping.abort(reason)
    await running
  }

  return {
    state: describe,
    move: async (diskId) => {
      const disks = await deps.disks()
      const from = diskHolding(place(), disks)
      if (from.id === diskId) return
      if (!place().connected) throw new HttpFailure(409, `Connect “${from.name}” first.`)

      const disk = disks.find((candidate) => candidate.id === diskId)
      if (disk === undefined) throw new HttpFailure(404, "That disk isn’t connected.")
      if (disk.id !== homeDiskId && !(await isFreeForStorage(disk.folder, root))) {
        throw new HttpFailure(409, `“${disk.name}” already has a folder named “codevisor”.`)
      }

      if (state.kind !== "idle") throw new HttpFailure(409, "Your files are already moving.")
      start(moveRecord(disk, previousFolder(root)))
    },
    cancel: async () => {
      if (state.kind === "switching" || state.kind === "cleaning") {
        throw new HttpFailure(409, "Your files are almost done moving, so this can’t be cancelled.")
      }
      await stop("cancelled")
    },
    resume: () => {
      const record = journal.read()
      if (record === undefined || state.kind !== "idle") return
      if (hasArrived(record)) {
        running = clean(record)
        return
      }
      start(record)
    },
    holdsChats: () => state.kind === "switching",
    close: () => stop("closing")
  }
}
