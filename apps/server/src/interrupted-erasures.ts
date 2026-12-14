import type { ErasurePause } from "./chat-erasure.js"
import { removeBot } from "./routes/bot-remove.js"
import { deleteServerSession } from "./routes/sessions.js"
import type {
  CodevisorServerConfig,
  CodevisorServerServices,
  EventFanout,
  RouteState
} from "./server-context-types.js"
import { run } from "./server-http.js"

export interface ErasureCleanup {
  readonly services: CodevisorServerServices
  readonly config: CodevisorServerConfig
  readonly fanout: EventFanout
  readonly routeState: RouteState
  readonly pause: ErasurePause
}

export const finishInterruptedErasures = async (cleanup: ErasureCleanup): Promise<void> => {
  for (const sessionId of await run(cleanup.services.db.listSessionErasures)) {
    await finishErasure(cleanup, sessionId).catch(reportFailure)
  }
}

const finishErasure = async (cleanup: ErasureCleanup, sessionId: string): Promise<void> => {
  const { services, config, fanout, routeState, pause } = cleanup
  const bot = await run(services.db.findBotOwning({ sessionId }))
  if (bot !== undefined) return removeBot(services, config, fanout, routeState, bot, pause)

  return deleteServerSession(services, fanout, sessionId, pause)
}

const reportFailure = (cause: unknown): void => {
  console.error(`Could not finish an interrupted chat delete: ${String(cause)}`)
}
