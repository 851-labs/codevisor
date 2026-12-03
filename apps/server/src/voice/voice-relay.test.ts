import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { LONGEST_WAIT_FOR_CLOSE_MS } from "./voice-line.js"
import { makeVoiceRelay, SPOKEN_CHUNK_CHARACTERS } from "./voice-relay.js"
import { makeFakeLiveConnection, spoken, toolCalled, toolOutputs } from "./voice-test-support.js"

const startRelay = (messageBot: (text: string) => Promise<void> = () => Promise.resolve()) => {
  const connection = makeFakeLiveConnection()
  const passedOn: Array<string> = []
  const ended = vi.fn()
  const relay = makeVoiceRelay(connection, {
    messageBot: (text) => {
      passedOn.push(text)
      return messageBot(text)
    },
    ended
  })
  return { connection, passedOn, ended, relay }
}

describe("voice relay", () => {
  it("sends the bot the message the assistant wrote, then lets the assistant carry on", async () => {
    const { connection, passedOn } = startRelay()
    const carriedOn = connection.whenSent("response.create")

    connection.emit(toolCalled("call_1", { text: " Did the build pass? " }))
    await carriedOn

    expect(passedOn).toEqual(["Did the build pass?"])
    expect(toolOutputs(connection)).toEqual([["call_1", { sent: true }]])
    expect(connection.sent.map((event) => event["type"])).toEqual([
      "response.item.create",
      "response.create"
    ])
  })

  it("tells the assistant why when its message doesn't reach the bot", async () => {
    const { connection } = startRelay(() => Promise.reject(new Error("Codevisor is updating.")))
    const carriedOn = connection.whenSent("response.create")

    connection.emit(toolCalled("call_1", { text: "Hello" }))
    await carriedOn

    expect(toolOutputs(connection)).toEqual([
      ["call_1", { sent: false, error: "Codevisor is updating." }]
    ])
  })

  it("sends nothing for an empty message or a tool it doesn't have, and says so", () => {
    const { connection, passedOn } = startRelay()

    connection.emit(toolCalled("call_1", { text: "  " }))
    connection.emit(toolCalled("call_2", { text: "Hi" }, "search_web"))

    expect(passedOn).toEqual([])
    expect(toolOutputs(connection)).toEqual([
      ["call_1", { sent: false, error: expect.stringContaining("empty") }],
      ["call_2", { sent: false, error: expect.stringContaining("search_web") }]
    ])
  })

  it("has the assistant say what the bot wrote", () => {
    const { connection, relay } = startRelay()

    relay.botSaid("Yes, it passed.")

    expect(spoken(connection)).toEqual([[null, "Yes, it passed."]])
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

  describe("hanging up", () => {
    beforeEach(() => {
      vi.useFakeTimers()
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it("ends once OpenAI confirms the hang-up", () => {
      const { connection, ended, relay } = startRelay()

      relay.hangUp()
      expect(connection.sent.at(-1)).toMatchObject({ type: "session.close" })
      expect(ended).not.toHaveBeenCalled()

      connection.emit({ type: "session.closed", reason: "close_requested" })

      expect(connection.isClosed()).toBe(true)
      expect(ended).toHaveBeenCalledOnce()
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
})
