import { setTimeout as sleep } from "node:timers/promises"

import { sessionEventSink } from "./routes/session-events.js"
import { run, type CodevisorServerServices, type EventFanout } from "./server-context.js"

export const deliverRunnerEvents = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string
): Promise<void> => {
  const events = services.runnerEvents
  if (events === undefined) return

  events.deliverTo({
    sinkFor: (sessionId) => sessionEventSink(services, fanout, serverId, sessionId),
    receipts: {
      applied: (journal) => run(services.db.readRunnerEventReceipts(journal)),
      record: (journal, sessionId, seq) =>
        run(services.db.recordRunnerEventReceipt(journal, sessionId, seq))
    }
  })
  await Promise.race([events.delivered(), sleep(BACKLOG_WAIT_MS, undefined, { ref: false })])
}

const BACKLOG_WAIT_MS = 30_000
