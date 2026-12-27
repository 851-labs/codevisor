import { describe, expect, it, onTestFinished, vi } from "vitest"

import type { EventJournal } from "../event-journal.js"
import { testJournal } from "../test-support.js"
import {
  uploadChatEvents,
  type PostChatBatch,
  type UploadAnswer,
  type UploadBatch
} from "./chat-uploads.js"

const say = (journal: EventJournal, chatId: string, text: string) =>
  journal.accept(chatId, { kind: "session.output", subjectId: chatId, payload: { text } })

interface Sent {
  readonly chatId: string
  readonly batch: UploadBatch
  readonly answer: (answer: UploadAnswer | Error) => void
}

const cloud = () => {
  const sent: Array<Sent> = []
  const post: PostChatBatch = (chatId, batch) =>
    new Promise((resolve, reject) => {
      sent.push({
        chatId,
        batch,
        answer: (answer) => (answer instanceof Error ? reject(answer) : resolve(answer))
      })
    })
  return { sent, post }
}

const start = (journal: EventJournal, post: PostChatBatch) => {
  const uploads = uploadChatEvents({
    journal,
    post,
    log: () => undefined,
    windowMs: 1,
    retryMs: () => 1
  })
  onTestFinished(uploads.close)
  return uploads
}

const texts = (batch: UploadBatch) =>
  batch.events.map((event) => Reflect.get(Object(event.payload), "text"))

const stream = (journal: EventJournal, chatId: string, text: string) =>
  journal.accept(chatId, {
    kind: "session.output",
    subjectId: chatId,
    payload: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } }
  })

const streamedText = (batch: UploadBatch) =>
  batch.events
    .map((event) => {
      const content: unknown = Reflect.get(Object(event.payload), "content")
      return String(Reflect.get(Object(content), "text"))
    })
    .join("")

describe("chat uploads", () => {
  it("sends a batch it lost the answer to again unchanged, so the cloud never applies merged text twice", async () => {
    const journal = testJournal()
    const { sent, post } = cloud()
    start(journal, post)
    await stream(journal, "a", "1\n")
    await stream(journal, "a", "2\n")
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    await stream(journal, "a", "3\n")
    let applied = ""
    let receipt = 0
    const apply = (batch: UploadBatch) => {
      for (const event of batch.events) {
        if (event.seq <= receipt) continue
        applied += streamedText({ ...batch, events: [event] })
        receipt = event.seq
      }
    }

    apply(sent[0]!.batch)
    sent[0]!.answer(new Error("the connection dropped before the answer came back"))
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]!.batch).toEqual(sent[0]!.batch)
    apply(sent[1]!.batch)
    sent[1]!.answer({ kind: "committed", through: receipt })
    await vi.waitFor(() => expect(sent).toHaveLength(3))
    apply(sent[2]!.batch)
    sent[2]!.answer({ kind: "committed", through: receipt })

    expect(applied).toBe("1\n2\n3\n")
    await vi.waitFor(() => expect(journal.confirmed()).toBe(3))
  })

  it("sends each chat's events in order and confirms the journal only once the cloud commits them", async () => {
    const journal = testJournal()
    const { sent, post } = cloud()
    start(journal, post)
    await say(journal, "a", "a1")
    await say(journal, "b", "b1")
    await say(journal, "a", "a2")

    await vi.waitFor(() => expect(sent).toHaveLength(2))
    const a = sent.find((entry) => entry.chatId === "a")!
    const b = sent.find((entry) => entry.chatId === "b")!
    expect(texts(a.batch)).toEqual(["a1", "a2"])
    expect(a.batch).toMatchObject({ journal: journal.id, after: 0 })

    b.answer({ kind: "committed", through: 2 })
    await vi.waitFor(() => expect(sent.length).toBeGreaterThanOrEqual(2))
    expect(journal.confirmed()).toBe(0)

    a.answer({ kind: "committed", through: 3 })
    await vi.waitFor(() => expect(journal.confirmed()).toBe(3))
  })

  it("keeps a chat's events and tries again when an upload fails", async () => {
    const journal = testJournal()
    const { sent, post } = cloud()
    const uploads = start(journal, post)
    await say(journal, "a", "a1")

    await vi.waitFor(() => expect(sent).toHaveLength(1))
    sent[0]!.answer(new Error("the cloud is restarting"))
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    expect(texts(sent[1]!.batch)).toEqual(["a1"])
    expect(journal.confirmed()).toBe(0)

    sent[1]!.answer({ kind: "committed", through: 1 })
    await uploads.uploaded()
    expect(journal.confirmed()).toBe(1)
  })

  it("batches what arrives while an upload is in flight into the next one", async () => {
    const journal = testJournal()
    const { sent, post } = cloud()
    start(journal, post)
    await say(journal, "a", "a1")
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    await say(journal, "a", "a2")
    await say(journal, "a", "a3")

    sent[0]!.answer({ kind: "committed", through: 1 })
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]!.batch).toMatchObject({ after: 1 })
    expect(texts(sent[1]!.batch)).toEqual(["a2", "a3"])
  })

  it("sends again from where the cloud says it is", async () => {
    const journal = testJournal()
    const { sent, post } = cloud()
    start(journal, post)
    await say(journal, "a", "a1")
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    sent[0]!.answer({ kind: "committed", through: 1 })
    await vi.waitFor(() => expect(journal.confirmed()).toBe(1))
    await say(journal, "b", "b1")
    await say(journal, "a", "a2")
    await vi.waitFor(() => expect(sent).toHaveLength(3))
    const a = sent.find((entry, index) => index > 0 && entry.chatId === "a")!
    expect(a.batch).toMatchObject({ after: 1 })

    a.answer({ kind: "resend", after: 0 })
    await vi.waitFor(() => expect(sent).toHaveLength(4))
    expect(sent[3]!.batch).toMatchObject({ after: 0 })
    expect(texts(sent[3]!.batch)).toEqual(["a2"])
  })

  it("sends neighbouring text chunks of a message as one event", async () => {
    const journal = testJournal()
    const { sent, post } = cloud()
    start(journal, post)
    const textChunk = (text: string) =>
      journal.accept("a", {
        kind: "session.output",
        subjectId: "a",
        payload: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } }
      })
    await textChunk("Hel")
    await textChunk("lo")

    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]!.batch.events).toEqual([
      {
        seq: 2,
        kind: "session.output",
        payload: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello" } }
      }
    ])
  })

  it("waits for the whole journal before archiving even when only one event fits in the queue", async () => {
    const journal = testJournal()
    const { sent, post } = cloud()
    await say(journal, "a", "first")
    await say(journal, "a", "last")
    await journal.saved()
    const uploads = uploadChatEvents({
      journal,
      post,
      log: () => undefined,
      windowMs: 1,
      maxOutstanding: 1
    })
    onTestFinished(uploads.close)
    const finished = vi.fn()
    const archived = uploads.uploaded().then(finished)
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    sent[0]!.answer({ kind: "committed", through: 1 })
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    expect(finished).not.toHaveBeenCalled()
    sent[1]!.answer({ kind: "committed", through: 2 })
    await archived
    expect(journal.confirmed()).toBe(2)
  })

  it("splits a backlog into bounded batches", async () => {
    const journal = testJournal()
    const { sent, post } = cloud()
    const uploads = uploadChatEvents({
      journal,
      post,
      log: () => undefined,
      windowMs: 1,
      maxBatchEvents: 2
    })
    onTestFinished(uploads.close)
    for (const text of ["a1", "a2", "a3"]) await say(journal, "a", text)

    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(texts(sent[0]!.batch)).toEqual(["a1", "a2"])
    sent[0]!.answer({ kind: "committed", through: 2 })
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    expect(texts(sent[1]!.batch)).toEqual(["a3"])
    sent[1]!.answer({ kind: "committed", through: 3 })
    await uploads.uploaded()
    expect(uploads.outstanding()).toBe(0)
  })
})
