import { setTimeout as sleep } from "node:timers/promises"

import { WINDOW_EVENTS, type SkippedEvent } from "@codevisor/runner"
import { Effect } from "effect"

import { reportServerError } from "./infra/diagnostics/server-diagnostics.js"
import { captureLeftoverTexts } from "./routes/assistant-artifacts.js"
import { saveSessionEvent } from "./routes/session-events.js"
import { findSession } from "./routes/session-workspace.js"
import { run, type CodevisorServerServices, type EventFanout } from "./server-context.js"

export const deliverRunnerEvents = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string
): Promise<void> => {
  const events = services.runnerEvents
  if (events === undefined) return

  events.deliverTo({
    sinkFor: (sessionId) => (event, saveReceipt) =>
      saveSessionEvent({ services, fanout, serverId, sessionId }, event, saveReceipt),
    exists: async (sessionId) => (await findSession(services.db, sessionId)) !== undefined,
    onSkipped: noteSkippedEvent,
    receipts: {
      applied: (journal) => run(services.db.readRunnerEventReceipts(journal)),
      record: (journal, sessionId, seq) =>
        Effect.runSync(services.db.recordRunnerEventReceipt(journal, sessionId, seq))
    }
  })
  await Promise.race([events.delivered(), sleep(BACKLOG_WAIT_MS, undefined, { ref: false })])
  await captureLeftoverTexts(services, fanout, serverId)
}

const BACKLOG_WAIT_MS = 30_000

const noteSkippedEvent = ({ route, waitedBefore }: SkippedEvent): void => {
  console.error(`[runner] Skipped an event of chat ${route}, which no longer exists`)
  const held = heldUp(waitedBefore)
  reportServerError(new Error("Skipped an event of a chat that no longer exists"), {
    component: "runner-events",
    groupBy: held,
    tags: { held_up: held }
  })
}

const heldUp = (waitedBefore: number): string => {
  if (waitedBefore >= WINDOW_EVENTS) return "every-chat"
  return waitedBefore > 0 ? "the-start" : "nothing"
}
