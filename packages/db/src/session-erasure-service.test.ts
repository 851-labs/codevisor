import { randomUUID } from "node:crypto"

import { expect, it, onTestFinished } from "vitest"

import { makeDatabase, type CodevisorDatabaseService } from "./index.js"
import { itemsPerErasureBatch } from "./session-erasure-service.js"
import { run, tempDatabase } from "./test-support.js"

const openDatabase = async (): Promise<CodevisorDatabaseService> => {
  const db = await run(makeDatabase({ filename: tempDatabase(), serverId: "local" }))
  onTestFinished(() => run(db.close))
  return db
}

const chatWithTurns = async (db: CodevisorDatabaseService, turns: number): Promise<string> => {
  const project = await run(db.createProject({ folderPath: `/tmp/erasure-${randomUUID()}` }))
  const chat = await run(db.createSession({ projectId: project.id, harnessId: "codex" }))
  for (let turn = 0; turn < turns; turn++) await appendTurn(db, chat.id, turn)
  return chat.id
}

const appendTurn = async (
  db: CodevisorDatabaseService,
  chatId: string,
  turn: number
): Promise<void> => {
  const append = (kind: "session.output" | "session.updated", payload: object) =>
    run(db.appendEvent(kind, chatId, payload))
  await append("session.output", {
    role: "user",
    messageId: `ask-${turn}`,
    startsTurn: true,
    text: `question ${turn}`
  })
  await append("session.updated", { turnId: `turn-${turn}`, turnState: "started" })
  await append("session.output", {
    sessionUpdate: "agent_message_chunk",
    messageId: `reply-${turn}`,
    content: { type: "text", text: `answer ${turn}` }
  })
  await append("session.updated", {
    stopReason: "end_turn",
    turnId: `turn-${turn}`,
    turnState: "ended"
  })
}

const messageCount = async (db: CodevisorDatabaseService, chatId: string): Promise<number> =>
  (await run(db.getTranscriptPage(chatId, undefined, 500))).items.length

const eraseEverything = async (db: CodevisorDatabaseService, chatId: string): Promise<void> => {
  while (await run(db.eraseSessionContentBatch(chatId))) continue
}

it("erases a chat's content a piece at a time and leaves other chats alone", async () => {
  const db = await openDatabase()
  const turns = itemsPerErasureBatch
  const doomed = await chatWithTurns(db, turns)
  const kept = await chatWithTurns(db, 1)
  const messagesBefore = await messageCount(db, doomed)
  const keptMessages = await messageCount(db, kept)

  expect(await run(db.eraseSessionContentBatch(doomed))).toBe(true)

  const messagesAfterOnePiece = await messageCount(db, doomed)
  expect(messagesAfterOnePiece).toBeGreaterThan(0)
  expect(messagesAfterOnePiece).toBeLessThan(messagesBefore)

  await eraseEverything(db, doomed)

  expect(await messageCount(db, doomed)).toBe(0)
  expect(keptMessages).toBeGreaterThan(0)
  expect(await messageCount(db, kept)).toBe(keptMessages)
  expect(await run(db.eraseSessionContentBatch(doomed))).toBe(false)
})

it("remembers a chat being erased until the chat itself is deleted", async () => {
  const db = await openDatabase()
  const doomed = await chatWithTurns(db, 1)

  await run(db.beginSessionErasure(doomed))
  await run(db.beginSessionErasure(doomed))
  await run(db.beginSessionErasure(randomUUID()))
  expect(await run(db.listSessionErasures)).toEqual([doomed])

  await eraseEverything(db, doomed)
  expect(await run(db.listSessionErasures)).toEqual([doomed])

  await run(db.deleteSession(doomed))
  expect(await run(db.listSessionErasures)).toEqual([])
})
