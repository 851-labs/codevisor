import { isRecord } from "./internal.js"
import type { CodexSession } from "./session.js"

export interface TurnCommand {
  readonly threadId: string
  readonly processId: string
}

export const forgetTurnCommands = (session: CodexSession): void => {
  session.turnCommands.clear()
}

export const noteTurnCommand = (session: CodexSession, payload: Record<string, unknown>): void => {
  const item = isRecord(payload.item) ? payload.item : {}
  if (item.type !== "commandExecution" || typeof item.processId !== "string") return

  const threadId = typeof payload.threadId === "string" ? payload.threadId : session.threadId
  session.turnCommands.set(`${threadId}:${item.processId}`, {
    threadId,
    processId: item.processId
  })
}

export const endTurnCommands = async (session: CodexSession): Promise<void> => {
  const commands = [...session.turnCommands.values()]
  forgetTurnCommands(session)
  await Promise.all(commands.map((command) => endCommand(session, command)))
}

const endCommand = async (session: CodexSession, command: TurnCommand): Promise<void> => {
  try {
    await session.client.request("thread/backgroundTerminals/terminate", command)
  } catch {}
}
