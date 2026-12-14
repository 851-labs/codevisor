import type { CodevisorDatabaseService } from "@codevisor/db"
import { Effect } from "effect"

export type ErasurePause = () => Promise<void>

export const letServerAnswer: ErasurePause = () =>
  new Promise((resolve) => {
    setImmediate(resolve)
  })

export const eraseChatContent = async (
  db: CodevisorDatabaseService,
  sessionId: string,
  pause: ErasurePause = letServerAnswer
): Promise<void> => {
  await run(db.beginSessionErasure(sessionId))
  await eraseMarkedContent(db, sessionId, pause)
}

export const eraseProjectChats = async (
  db: CodevisorDatabaseService,
  projectId: string,
  pause: ErasurePause = letServerAnswer
): Promise<void> => {
  const chats = (await run(db.listSessions)).filter((chat) => isIn(chat.projectId, projectId))
  for (const chat of chats) await run(db.beginSessionErasure(chat.id))
  for (const chat of chats) await eraseMarkedContent(db, chat.id, pause)
}

const eraseMarkedContent = async (
  db: CodevisorDatabaseService,
  sessionId: string,
  pause: ErasurePause
): Promise<void> => {
  while (await run(db.eraseSessionContentBatch(sessionId))) await pause()
}

const isIn = (chatProjectId: string, projectId: string): boolean =>
  chatProjectId.toLowerCase() === projectId.toLowerCase()

const run = <A, E>(effect: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(effect)
