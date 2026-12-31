import { run, type CodevisorServerServices } from "../server-context.js"
import { botForChat } from "./bot-turns.js"
import { isQueuedEvent } from "./queued-events.js"

export const heldForUsageLimit = async (
  services: CodevisorServerServices,
  sessionId: string
): Promise<boolean> => {
  if (!(await botAwaitsReset(services, sessionId))) return false
  return !(await userPromptQueued(services, sessionId))
}

const botAwaitsReset = async (
  services: CodevisorServerServices,
  sessionId: string
): Promise<boolean> => {
  const resume = await run(services.db.getAutoResume(sessionId))
  if (resume?.state !== "waiting") return false

  return (await botForChat(services, sessionId)) !== undefined
}

const userPromptQueued = async (
  services: CodevisorServerServices,
  sessionId: string
): Promise<boolean> =>
  (await run(services.db.listPromptQueue(sessionId))).some((item) => !isQueuedEvent(item))
