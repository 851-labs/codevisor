import { setTimeout as delay } from "node:timers/promises"

import type { Bot, SessionSummary } from "@codevisor/api"
import {
  removeUnreferencedAttachments,
  type AttachmentStore,
  type CodevisorDatabaseService
} from "@codevisor/db"
import { Effect } from "effect"

import {
  archiveRetentionPolicy,
  type ArchiveRetentionPolicy
} from "./infra/archive-retention-policy.js"

export interface ArchiveRetentionDeps {
  readonly isBusy: () => boolean
  readonly db: CodevisorDatabaseService
  readonly attachments: AttachmentStore
  readonly deleteChat: (chat: SessionSummary) => Promise<void>
  readonly removeBot: (bot: Bot) => Promise<void>
  readonly finishErasures: () => Promise<void>
  readonly forgetUnrestorableSnapshots: () => Promise<void>
}

export interface ArchiveRetentionSchedule {
  readonly firstSweepMs: number
  readonly intervalMs: number
}

export const archiveRetentionSchedule: ArchiveRetentionSchedule = {
  firstSweepMs: 60_000,
  intervalMs: 3_600_000
}

export const startArchiveRetention = (
  deps: ArchiveRetentionDeps,
  schedule: ArchiveRetentionSchedule = archiveRetentionSchedule
): (() => void) => {
  const controller = new AbortController()
  const sweep = singleFlight(() => sweepArchives(deps, Date.now(), controller.signal))
  const first = setTimeout(sweep, schedule.firstSweepMs)
  const repeat = setInterval(sweep, schedule.intervalMs)
  first.unref()
  repeat.unref()
  return () => {
    controller.abort()
    clearTimeout(first)
    clearInterval(repeat)
  }
}

export const retentionPause = (isBusy: () => boolean) => (): Promise<void> =>
  delay(isBusy() ? busyPauseMs : idlePauseMs)

export const sweepArchives = async (
  deps: ArchiveRetentionDeps,
  now: number,
  signal = new AbortController().signal
): Promise<void> => {
  const sweep = { ...deps, now, signal }
  await deps.finishErasures()
  if (signal.aborted) return
  await expireByRetention(sweep)
  if (signal.aborted) return
  await deps.forgetUnrestorableSnapshots()
  if (signal.aborted) return
  await removeUnreferencedAttachments(deps.db, deps.attachments)
  await reclaimSpace(sweep)
}

interface ArchiveSweep extends ArchiveRetentionDeps {
  readonly now: number
  readonly signal: AbortSignal
}

const busyPauseMs = 64
const idlePauseMs = 8
const unusedFilesPerSweep = 128
const vacuumBudgetMs = 30 * 60_000

const reclaimSpace = async (sweep: ArchiveSweep): Promise<void> => {
  const budget = AbortSignal.timeout(vacuumBudgetMs)
  const stop = AbortSignal.any([sweep.signal, budget])
  while (!stop.aborted) {
    const more = await run(sweep.db.releaseFreeSpaceBatch)
    if (!more) return
    await pause(sweep)
  }
}

const pause = (sweep: ArchiveSweep): Promise<void> => retentionPause(sweep.isBusy)()

const expireByRetention = async (sweep: ArchiveSweep): Promise<void> => {
  const policy = await currentPolicy(sweep)
  if (policy === undefined) return

  await removeExpiredBots(sweep, policy)
  if (sweep.signal.aborted) return
  await deleteExpiredChats(sweep, policy)
  await deleteUnusedFiles(sweep)
}

const currentPolicy = async (sweep: ArchiveSweep): Promise<ArchiveRetentionPolicy | undefined> => {
  if (sweep.signal.aborted) return undefined
  return archiveRetentionPolicy(sweep.db, sweep.now)
}

const removeExpiredBots = async (
  sweep: ArchiveSweep,
  policy: ArchiveRetentionPolicy
): Promise<void> => {
  const bots = await run(sweep.db.listBots)
  for (const bot of bots.filter((item) => isExpiredBot(item, policy))) {
    const current = await currentPolicy(sweep)
    if (current === undefined) return
    const latest = await run(sweep.db.getBot(bot.id))
    if (latest === undefined || !isExpiredBot(latest, current)) continue
    await sweep.removeBot(latest).catch(reportFailure)
    await pause(sweep)
  }
}

const deleteExpiredChats = async (
  sweep: ArchiveSweep,
  policy: ArchiveRetentionPolicy
): Promise<void> => {
  const botHomes = new Set((await run(sweep.db.listBots)).map((bot) => bot.projectId))
  const expired = (await run(sweep.db.listSessions)).filter(
    (chat) => !botHomes.has(chat.projectId) && isExpiredChat(chat, policy)
  )
  for (const chat of expired) {
    const current = await currentPolicy(sweep)
    if (current === undefined) return
    await deleteIfStillExpired(sweep, chat.id, current).catch(reportFailure)
    await pause(sweep)
  }
}

const deleteIfStillExpired = async (
  sweep: ArchiveSweep,
  id: string,
  policy: ArchiveRetentionPolicy
): Promise<void> => {
  const chat = await run(sweep.db.getSessionSummary(id))
  if (isExpiredChat(chat, policy)) await sweep.deleteChat(chat)
}

const deleteUnusedFiles = async (sweep: ArchiveSweep): Promise<void> => {
  const policy = await currentPolicy(sweep)
  if (policy === undefined) return
  const expired = (await run(sweep.db.listUnusedFiles)).filter((file) =>
    policy.hasExpired(file.createdAt)
  )
  const batch = expired.slice(0, unusedFilesPerSweep)
  if (batch.length === 0) return
  await run(sweep.db.deleteFiles(batch.map((file) => file.id)))
}

const isExpiredBot = (bot: Bot, policy: ArchiveRetentionPolicy): boolean =>
  bot.isArchived && policy.hasExpired(bot.archivedAt)

const isExpiredChat = (chat: SessionSummary, policy: ArchiveRetentionPolicy): boolean =>
  chat.isArchived === true && policy.hasExpired(chat.archivedAt)

const singleFlight = (work: () => Promise<void>): (() => void) => {
  let running: Promise<void> | undefined
  return () => {
    running ??= work()
      .catch(reportFailure)
      .finally(() => {
        running = undefined
      })
  }
}

const reportFailure = (cause: unknown): void => {
  console.error(`Archive cleanup failed: ${String(cause)}`)
}

const run = <A, E>(effect: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(effect)
