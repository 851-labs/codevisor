import { describe, expect, it } from "vitest"

import { wavFile, withoutSilence } from "./voice-audio.js"

const pcm = (samples: ReadonlyArray<number>): Buffer => Buffer.from(Int16Array.from(samples).buffer)

const SECOND = 1_000

describe("voice audio", () => {
  it("cuts the silence before and after speech down to a short pause", () => {
    const quiet = Array.from({ length: SECOND }, () => 12)
    const trimmed = withoutSilence(pcm([...quiet, 9_000, -9_000, ...quiet]), SECOND)

    expect(trimmed.length / 2).toBe(120 + 2 + 120)
    expect(trimmed.readInt16LE(120 * 2)).toBe(9_000)
  })

  it("has nothing left when there was no speech", () => {
    expect(withoutSilence(pcm([0, 40, -40, 0]), SECOND).length).toBe(0)
  })

  it("wraps the samples as a mono 16-bit sound file", () => {
    const file = wavFile(pcm([1, 2, 3]), 24_000)

    expect(file.subarray(0, 4).toString("ascii")).toBe("RIFF")
    expect(file.readUInt32LE(4)).toBe(file.length - 8)
    expect([file.readUInt16LE(22), file.readUInt32LE(24), file.readUInt16LE(34)]).toEqual([
      1, 24_000, 16
    ])
    expect(file.readUInt32LE(40)).toBe(6)
    expect(file.readInt16LE(48)).toBe(3)
  })
})
