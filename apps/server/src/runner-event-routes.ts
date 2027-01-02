import { setTimeout as sleep } from "node:timers/promises"

import { DatabaseError } from "@codevisor/db"
import { WINDOW_EVENTS, type LateNotice, type SkippedEvent } from "@codevisor/runner"
import { Effect } from "effect"

import { reportServerError, type ReportSentence } from "./infra/diagnostics/server-diagnostics.js"
import { captureLeftoverTexts } from "./routes/assistant-artifacts.js"
import { saveSessionEvent } from "./routes/session-events.js"
import { findSession } from "./routes/session-workspace.js"
import { run, type CodevisorServerServices, type EventFanout } from "./server-context.js"
import type { StartupWork } from "./startup-progress.js"

export const deliverRunnerEvents = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string,
  onWork: (work: StartupWork) => void = () => undefined
): Promise<void> => {
  const events = services.runnerEvents
  if (events === undefined) return

  let noteSaved = countSavedEvents(onWork)

  events.deliverTo({
    sinkFor: (sessionId) => async (event, saveReceipt) => {
      await saveSessionEvent({ services, fanout, serverId, sessionId }, event, saveReceipt)
      noteSaved()
    },
    exists: async (sessionId) => (await findSession(services.db, sessionId)) !== undefined,
    onSkipped: noteSkippedEvent,
    onLate: noteLateEvents,
    receipts: {
      applied: (journal) => run(services.db.readRunnerEventReceipts(journal)),
      record: (journal, sessionId, seq) =>
        Effect.runSync(services.db.recordRunnerEventReceipt(journal, sessionId, seq))
    }
  })
  await Promise.race([events.delivered(), sleep(BACKLOG_WAIT_MS, undefined, { ref: false })])
  noteSaved = () => undefined
  await captureLeftoverTexts(services, fanout, serverId)
}

const APP_RESTARTS_SILENT_SERVER_MS = 30_000
const BACKLOG_WAIT_MS = APP_RESTARTS_SILENT_SERVER_MS - 10_000

const countSavedEvents = (onWork: (work: StartupWork) => void): (() => void) => {
  let completed = 0
  return () => {
    completed += 1
    onWork({ id: "runner-events", name: "Saving agent events", completed, total: 0 })
  }
}

const noteSkippedEvent = ({ route, waitedBefore }: SkippedEvent): void => {
  console.error(`[runner] Skipped an event of chat ${route}, which no longer exists`)
  const held = heldUp(waitedBefore)
  reportServerError(new Error("Skipped an event"), {
    component: "runner-events",
    sentence: "Skipped an event of a chat that no longer exists",
    groupBy: "held_up",
    tags: { held_up: held }
  })
}

const noteLateEvents = (notice: LateNotice): void => {
  const { route } = notice
  if (notice.kind === "putAside") {
    const { cause } = notice
    const reason = cause instanceof Error ? cause.message : String(cause)
    console.error(`[runner] Put the events of chat ${route} aside, to save them later: ${reason}`)
    reportLateEvents("Put the events of a chat aside, because one can't be saved", causeTags(cause))
    return
  }
  if (notice.kind === "saved") {
    console.log(`[runner] Saved the events of chat ${route} that had been put aside`)
    return
  }
  console.error(`[runner] Too many events of chat ${route} wait, so the next ones are dropped`)
  reportLateEvents("Dropped events of a chat, because too many wait to be saved", {})
}

const reportLateEvents = (sentence: ReportSentence, tags: Readonly<Record<string, string>>): void =>
  reportServerError(new Error(sentence), { component: "runner-events", sentence, tags })

const causeTags = (cause: unknown): Readonly<Record<string, string>> => {
  if (!(cause instanceof DatabaseError)) {
    return { error_name: cause instanceof Error ? cause.name : "Error" }
  }
  const { operation, sqliteCode } = cause
  return { operation, ...(sqliteCode === undefined ? {} : { sqlite_code: sqliteCode }) }
}

const heldUp = (waitedBefore: number): string => {
  if (waitedBefore >= WINDOW_EVENTS) return "every-chat"
  return waitedBefore > 0 ? "the-start" : "nothing"
}
