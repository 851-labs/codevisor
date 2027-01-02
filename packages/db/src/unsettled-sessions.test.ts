import { describe, expect, it } from "vitest"

import type { CodevisorDatabaseService } from "./service.js"
import { memoryDatabase, run } from "./test-support.js"

type Leave = (db: CodevisorDatabaseService, chat: string) => Promise<unknown>

const turn =
  (turnState: "started" | "ended"): Leave =>
  (db, chat) =>
    run(db.appendEvent("session.updated", chat, { initiatedBy: "user", turnId: "turn", turnState }))

const startsTurn = turn("started")

const queuesPrompt: Leave = (db, chat) => run(db.createPromptQueueItem(chat, "And then?"))

describe("listUnsettledSessions", () => {
  it.each<readonly [string, Leave]>([
    ["works on a turn", startsTurn],
    [
      "has a half answer",
      (db, chat) => run(db.appendConversationItem(chat, "assistant", "half", "The first", true))
    ],
    [
      "has taken a prompt",
      async (db, chat) => {
        await queuesPrompt(db, chat)
        await run(db.claimPromptQueueItem(chat))
      }
    ],
    [
      "asks a question",
      (db, chat) =>
        run(
          db.appendEvent("session.output", chat, {
            sessionUpdate: "question",
            questionId: "q",
            questions: [{ id: "db", question: "Which database?", options: [], allowsOther: true }]
          })
        )
    ],
    [
      "has a background task",
      (db, chat) =>
        run(
          db.appendEvent("session.updated", chat, {
            backgroundTasks: [{ id: "t", description: "Build", status: "running" }]
          })
        )
    ],
    [
      "started a turn after it was archived",
      async (db, chat) => {
        await run(db.archiveSession(chat))
        await startsTurn(db, chat)
      }
    ]
  ])("names a chat that %s", async (_, leave) => {
    const { db, session } = await memoryDatabase()

    await leave(db, session.id)

    expect(await run(db.listUnsettledSessions)).toEqual([session.id])
  })

  it("leaves out a chat whose turn is over and whose prompts wait", async () => {
    const { db, session } = await memoryDatabase()
    await startsTurn(db, session.id)
    await turn("ended")(db, session.id)
    await queuesPrompt(db, session.id)

    expect(await run(db.listUnsettledSessions)).toEqual([])
  })
})
