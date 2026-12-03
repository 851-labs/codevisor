import { setTimeout as sleep } from "node:timers/promises"

import { Effect } from "effect"

import { captureLeftoverTexts } from "./routes/assistant-artifacts.js"
import { saveSessionEvent } from "./routes/session-events.js"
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
