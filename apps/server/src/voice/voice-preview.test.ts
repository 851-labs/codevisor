import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  LONGEST_PREVIEW_MS,
  QUIET_AFTER_PREVIEW_MS,
  recordVoicePreview,
  SILENCE_CHUNK_MS
} from "./voice-preview.js"
import { makeFakeLiveConnection, said, sounded } from "./voice-test-support.js"

const sentOf = (connection: ReturnType<typeof makeFakeLiveConnection>, type: string): number =>
  connection.sent.filter((event) => event["type"] === type).length

const samplesOf = (audio: Buffer): Array<number> =>
  Array.from({ length: audio.length / 2 }, (_, index) => audio.readInt16LE(index * 2))

describe("voice preview", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it("keeps what the voice said once it stops talking", async () => {
    const connection = makeFakeLiveConnection()
    const recording = recordVoicePreview(connection)

    connection.emit(sounded([0, 0]))
    connection.emit(sounded([4_000, -4_000]))
    connection.emit(said("Hi"))
    await vi.advanceTimersByTimeAsync(QUIET_AFTER_PREVIEW_MS - 1)
    connection.emit(sounded([5_000, 0, 0]))
    connection.emit(said(" there"))
    await vi.advanceTimersByTimeAsync(QUIET_AFTER_PREVIEW_MS - 1)
    expect(sentOf(connection, "session.close")).toBe(0)

    await vi.advanceTimersByTimeAsync(1)
    expect(samplesOf(await recording)).toEqual([0, 0, 4_000, -4_000, 5_000, 0, 0])
    expect(sentOf(connection, "session.close")).toBe(1)
  })

  it("feeds the voice silence to listen to, so it starts talking, until it is done", async () => {
    const connection = makeFakeLiveConnection()
    const recording = recordVoicePreview(connection)

    await vi.advanceTimersByTimeAsync(SILENCE_CHUNK_MS * 3)
    expect(sentOf(connection, "session.input_audio.append")).toBe(3)

    connection.emit({ type: "session.closed", reason: "close_requested" })
    await recording
    await vi.advanceTimersByTimeAsync(SILENCE_CHUNK_MS * 3)
    expect(sentOf(connection, "session.input_audio.append")).toBe(3)
  })

  it("gives up with nothing when the voice never speaks", async () => {
    const connection = makeFakeLiveConnection()
    const recording = recordVoicePreview(connection)
    connection.emit(sounded([0, 0, 0]))

    await vi.advanceTimersByTimeAsync(LONGEST_PREVIEW_MS)

    expect((await recording).length).toBe(0)
    expect(sentOf(connection, "session.close")).toBe(1)
  })
})
