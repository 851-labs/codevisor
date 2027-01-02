import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  LONGEST_WAIT_FOR_WORDS_MS,
  openDictationRelay,
  type DictationReply
} from "./dictation-relay.js"
import { makeFakeLiveConnection } from "./voice-test-support.js"

const ITEM = "conversation.item.input_audio_transcription"
const ready = { type: "session.updated" }
const more = (item_id: string, delta: string) => ({ type: `${ITEM}.delta`, item_id, delta })
const whole = (item_id: string, transcript: string) => ({
  type: `${ITEM}.completed`,
  item_id,
  transcript
})

const samples = (milliseconds: number, level: number): Buffer =>
  Buffer.from(new Int16Array(24 * milliseconds).fill(level).buffer)
const speech = (milliseconds = 100): Buffer => samples(milliseconds, 6_000)
const silence = (milliseconds = 100): Buffer => samples(milliseconds, 0)

const setUp = () => {
  const connection = makeFakeLiveConnection()
  const replies: Array<DictationReply> = []
  const relay = openDictationRelay(connection, (reply) => replies.push(reply))
  const sent = (type: string) => connection.sent.filter((event) => event["type"] === type).length
  return { connection, relay, replies, sent }
}

describe("a dictation that OpenAI writes down", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("keeps what is said before OpenAI is ready", () => {
    const { connection, relay, sent } = setUp()
    relay.hear(speech())
    relay.hear(speech())
    expect(sent("input_audio_buffer.append")).toBe(0)

    connection.emit(ready)
    expect(sent("input_audio_buffer.append")).toBe(2)
  })

  it("settles words at a pause and keeps listening through a long silence", () => {
    const { connection, relay, replies, sent } = setUp()
    connection.emit(ready)
    relay.hear(speech())
    connection.emit(more("a", "Make the"))
    connection.emit(more("a", " side bar"))
    expect(replies.at(-1)).toEqual({ type: "words", settled: "", unsure: "Make the side bar" })

    for (let index = 0; index < 600; index += 1) relay.hear(silence())
    expect(sent("input_audio_buffer.commit")).toBe(1)

    connection.emit(whole("a", "Make the sidebar"))
    connection.emit(more("b", "wider"))
    expect(replies.at(-1)).toEqual({
      type: "words",
      settled: "Make the sidebar",
      unsure: " wider"
    })
    expect(connection.isClosed()).toBe(false)
  })

  it("keeps the order of what was said when answers overtake each other", () => {
    const { connection, replies } = setUp()
    connection.emit(ready)
    connection.emit(more("a", "first"))
    connection.emit(more("b", "second"))
    connection.emit(whole("b", "Second."))
    expect(replies.at(-1)).toEqual({ type: "words", settled: "", unsure: "first Second." })
    connection.emit(whole("a", "First."))
    expect(replies.at(-1)).toEqual({ type: "words", settled: "First. Second.", unsure: "" })
  })

  it("waits for the last words after it is finished", () => {
    const { connection, relay, replies } = setUp()
    connection.emit(ready)
    relay.hear(speech())
    relay.finish()
    expect(connection.isClosed()).toBe(false)

    connection.emit(whole("a", "Ship it"))
    expect(replies).toEqual([{ type: "words", settled: "Ship it", unsure: "" }, { type: "done" }])
    expect(connection.isClosed()).toBe(true)
  })

  it("hears a short word that was finished before OpenAI was ready", () => {
    const { connection, relay, replies, sent } = setUp()
    relay.hear(speech())
    relay.finish()
    connection.emit(ready)
    expect(sent("input_audio_buffer.commit")).toBe(1)
    connection.emit(whole("a", "Yes"))
    expect(replies.at(-1)).toEqual({ type: "done" })
  })

  it("is done at once when nothing was said", () => {
    const { connection, relay, replies, sent } = setUp()
    connection.emit(ready)
    relay.hear(silence())
    relay.finish()
    expect(replies).toEqual([{ type: "done" }])
    expect(sent("input_audio_buffer.commit")).toBe(0)
  })

  it("doesn't wait forever for the last words", () => {
    const { connection, relay, replies } = setUp()
    connection.emit(ready)
    relay.hear(speech())
    relay.finish()
    vi.advanceTimersByTime(LONGEST_WAIT_FOR_WORDS_MS)
    expect(replies).toEqual([{ type: "done" }])
    expect(connection.isClosed()).toBe(true)
  })

  it("says why OpenAI refused, and when the connection was lost", () => {
    const refused = setUp()
    refused.connection.emit({ type: "error", error: { message: "no credit" } })
    expect(refused.replies).toEqual([
      { type: "failed", reason: "refused", message: "OpenAI couldn't write this down: no credit" }
    ])

    const lost = setUp()
    lost.connection.close()
    expect(lost.replies).toMatchObject([{ type: "failed", reason: "lost" }])
  })

  it("says nothing more after it was cancelled", () => {
    const { connection, relay, replies } = setUp()
    connection.emit(ready)
    relay.cancel()
    connection.emit(more("a", "late"))
    expect(replies).toEqual([])
    expect(connection.isClosed()).toBe(true)
  })

  it("keeps the words it had when OpenAI can't settle them", () => {
    const { connection, replies } = setUp()
    connection.emit(ready)
    connection.emit(more("a", "almost"))
    connection.emit({ type: `${ITEM}.failed`, item_id: "a" })
    expect(replies.at(-1)).toEqual({ type: "words", settled: "almost", unsure: "" })
  })
})
