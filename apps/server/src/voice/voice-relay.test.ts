import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { LONGEST_WAIT_FOR_CLOSE_MS } from "./voice-line.js"
import {
  LONGEST_WAIT_FOR_WORDS_MS,
  makeVoiceRelay,
  NOTHING_HEARD,
  QUIET_BEFORE_SENDING_MS,
  SPOKEN_CHUNK_CHARACTERS
} from "./voice-relay.js"
import { handedOff, heard, makeFakeLiveConnection, spoken } from "./voice-test-support.js"

const startRelay = (sendToBot: (text: string) => Promise<void> = () => Promise.resolve()) => {
  const connection = makeFakeLiveConnection()
  const passedOn: Array<string> = []
  const ended = vi.fn()
  const relay = makeVoiceRelay(connection, {
    sendToBot: (text) => {
      passedOn.push(text)
      return sendToBot(text)
    },
    ended
  })
  return { connection, passedOn, ended, relay }
}

describe("voice relay", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it("passes on what the user said once they go quiet after a hand-off", async () => {
    const { connection, passedOn } = startRelay()
    connection.emit(heard("Did the"))
    connection.emit(heard(" build pass?"))
    connection.emit(handedOff("item_1"))

    await vi.advanceTimersByTimeAsync(QUIET_BEFORE_SENDING_MS - 1)
    expect(passedOn).toEqual([])

    await vi.advanceTimersByTimeAsync(1)
    expect(passedOn).toEqual(["Did the build pass?"])
  })

  it("waits for words that arrive after the hand-off, and sends each request once", async () => {
    const { connection, passedOn } = startRelay()
    connection.emit(handedOff("item_1"))
    await vi.advanceTimersByTimeAsync(QUIET_BEFORE_SENDING_MS - 1)
    connection.emit(heard("Ship it."))
    await vi.advanceTimersByTimeAsync(QUIET_BEFORE_SENDING_MS - 1)
    expect(passedOn).toEqual([])

    await vi.advanceTimersByTimeAsync(1)
    connection.emit(heard(" And then tell me."))
    connection.emit(handedOff("item_2"))
    await vi.advanceTimersByTimeAsync(QUIET_BEFORE_SENDING_MS)

    expect(passedOn).toEqual(["Ship it.", "And then tell me."])
  })

  it("stops waiting for a pause when the user keeps talking", async () => {
    const { connection, passedOn } = startRelay()
    connection.emit(handedOff("item_1"))
    const stillTalking = setInterval(() => connection.emit(heard("and ")), 300)

    await vi.advanceTimersByTimeAsync(LONGEST_WAIT_FOR_WORDS_MS - 1)
    expect(passedOn).toEqual([])

    await vi.advanceTimersByTimeAsync(1)
    clearInterval(stillTalking)
    expect(passedOn.map((text) => text.split(" ").length)).toEqual([13])
  })

  it("asks for a repeat when a hand-off comes with no words", async () => {
    const { connection, passedOn } = startRelay()
    connection.emit(handedOff("item_1"))

    await vi.advanceTimersByTimeAsync(QUIET_BEFORE_SENDING_MS)

    expect(passedOn).toEqual([])
    expect(spoken(connection)).toEqual([["item_1", NOTHING_HEARD]])
  })

  it("says why when the user's words don't reach the bot", async () => {
    const { connection } = startRelay(() => Promise.reject(new Error("Codevisor is updating.")))
    connection.emit(heard("Hello"))
    connection.emit(handedOff("item_1"))

    await vi.advanceTimersByTimeAsync(QUIET_BEFORE_SENDING_MS)

    expect(spoken(connection)).toEqual([
      ["item_1", "That didn't reach the bot. Tell the user: Codevisor is updating."]
    ])
  })

  it("speaks the bot's messages, against the request they answer once there is one", () => {
    const { connection, relay } = startRelay()
    relay.botSaid("An agent finished.")
    connection.emit(handedOff("item_1"))
    relay.botSaid("Yes, it passed.")

    expect(spoken(connection)).toEqual([
      [null, "An agent finished."],
      ["item_1", "Yes, it passed."]
    ])
  })

  it("splits a long message at sentence ends so each piece fits one update", () => {
    const { connection, relay } = startRelay()
    const sentence = `${"word ".repeat(100).trim()}.`
    relay.botSaid(Array.from({ length: 4 }, () => sentence).join(" "))

    const pieces = spoken(connection).map(([, content]) => String(content))
    expect(pieces.length).toBeGreaterThan(1)
    expect(pieces.every((piece) => piece.length <= SPOKEN_CHUNK_CHARACTERS)).toBe(true)
    expect(pieces.every((piece) => piece.endsWith("."))).toBe(true)
    expect(pieces.join(" ").split(" ")).toHaveLength(400)
  })

  it("ends once OpenAI confirms the hang-up, and drops what was still waiting", async () => {
    const { connection, passedOn, ended, relay } = startRelay()
    connection.emit(heard("Never mind"))
    connection.emit(handedOff("item_1"))

    relay.hangUp()
    expect(connection.sent.at(-1)).toMatchObject({ type: "session.close" })
    expect(ended).not.toHaveBeenCalled()

    connection.emit({ type: "session.closed", reason: "close_requested" })
    await vi.advanceTimersByTimeAsync(LONGEST_WAIT_FOR_WORDS_MS)

    expect(connection.isClosed()).toBe(true)
    expect(ended).toHaveBeenCalledOnce()
    expect(passedOn).toEqual([])
  })

  it("ends on its own when the hang-up is never confirmed", async () => {
    const { connection, ended, relay } = startRelay()
    relay.hangUp()

    await vi.advanceTimersByTimeAsync(LONGEST_WAIT_FOR_CLOSE_MS - 1)
    expect(ended).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(connection.isClosed()).toBe(true)
    expect(ended).toHaveBeenCalledOnce()
  })
})
