import type { CodevisorDatabaseService } from "@codevisor/db"
import { expect, it } from "vitest"

import { eraseChatContent, eraseProjectChats } from "./chat-erasure.js"
import { makeServices, run } from "./test-support.js"

const turnsNeedingSeveralPieces = 40

const chatWithTurns = async (db: CodevisorDatabaseService, projectId: string, turns: number) => {
  const chat = await run(db.createSession({ projectId, harnessId: "codex" }))
  for (let turn = 0; turn < turns; turn++) {
    await run(
      db.appendEvent("session.output", chat.id, {
        role: "user",
        messageId: `ask-${turn}`,
        startsTurn: true,
        text: `question ${turn}`
      })
    )
  }
  return chat.id
}

const messageCount = async (db: CodevisorDatabaseService, chatId: string): Promise<number> =>
  (await run(db.getTranscriptPage(chatId, undefined, 500))).items.length

it("lets the server answer other work between the pieces of a large chat delete", async () => {
  const { db } = (await makeServices()).services
  const project = await run(db.createProject({ folderPath: "/tmp/erasure-large" }))
  const chat = await chatWithTurns(db, project.id, turnsNeedingSeveralPieces)
  const order: Array<string> = []
  setImmediate(() => order.push("other work"))

  await eraseChatContent(db, chat)
  order.push("erased")

  expect(order).toEqual(["other work", "erased"])
  expect(await messageCount(db, chat)).toBe(0)
  expect(await run(db.listSessionErasures)).toEqual([chat])
})

it("erases every chat of one project and no chat of another", async () => {
  const { db } = (await makeServices()).services
  const doomed = await run(db.createProject({ folderPath: "/tmp/erasure-doomed" }))
  const kept = await run(db.createProject({ folderPath: "/tmp/erasure-kept" }))
  const first = await chatWithTurns(db, doomed.id, 2)
  const second = await chatWithTurns(db, doomed.id, 2)
  const other = await chatWithTurns(db, kept.id, 2)
  const otherMessages = await messageCount(db, other)

  await eraseProjectChats(db, doomed.id)

  expect(await messageCount(db, first)).toBe(0)
  expect(await messageCount(db, second)).toBe(0)
  expect(otherMessages).toBeGreaterThan(0)
  expect(await messageCount(db, other)).toBe(otherMessages)
  expect((await run(db.listSessionErasures)).toSorted()).toEqual([first, second].toSorted())
})
