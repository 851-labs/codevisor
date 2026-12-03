import { Readable } from "node:stream"

import { describe, expect, it } from "vitest"

import { describeThrown, reviveThrown } from "./thrown-errors.js"
import { decodeMessage, encodeMessage } from "./wire-frames.js"
import {
  decodeResult,
  decodeValues,
  encodeResult,
  encodeValues,
  refusingCallbacks,
  refusingDecodeHooks
} from "./wire-values.js"

const listener = (line: string): string => line

const noStream = (): never => {
  throw new Error("No stream expected")
}

const acrossTheWire = (value: unknown): unknown => {
  const decoded = decodeMessage(encodeMessage({ value }))
  return typeof decoded === "object" && decoded !== null && "value" in decoded
    ? decoded.value
    : undefined
}

const overTheWire = (value: unknown): unknown =>
  decodeResult(acrossTheWire(encodeResult(value, noStream)), noStream)

describe("values sent between the server and the runner", () => {
  it("arrive with the shapes they left with", () => {
    const sent = {
      missing: undefined,
      bytes: new Uint8Array([1, 2, 3]),
      at: new Date("2026-01-02T03:04:05.000Z"),
      names: new Set(["a", "b"]),
      list: [undefined, 1, { nested: "yes" }],
      nothing: null
    }

    expect(overTheWire(sent)).toEqual({
      bytes: Buffer.from([1, 2, 3]),
      at: new Date("2026-01-02T03:04:05.000Z"),
      names: new Set(["a", "b"]),
      list: [undefined, 1, { nested: "yes" }],
      nothing: null
    })
    expect(overTheWire(undefined)).toBeUndefined()
  })

  it("turn functions and abort signals into handles the other side resolves", () => {
    const callbacks: Array<(...args: ReadonlyArray<unknown>) => unknown> = []
    const signals: Array<AbortSignal> = []
    const signal = new AbortController().signal

    const encoded = encodeValues(["url", listener, { signal }], {
      callback: (callback) => callbacks.push(callback) - 1,
      signal: (sent) => signals.push(sent),
      stream: noStream
    })
    const received = new AbortController().signal
    const answered: Array<ReadonlyArray<unknown>> = []
    const decoded = decodeValues(acrossTheWire(encoded), {
      callback:
        (ref) =>
        (...args) =>
          answered.push([ref, ...args]),
      signal: () => received,
      stream: noStream
    })

    expect(callbacks).toEqual([listener])
    expect(signals).toEqual([signal])
    expect(decoded[0]).toBe("url")
    expect(decoded[2]).toEqual({ signal: received })
    const forward = decoded[1]
    if (typeof forward !== "function") throw new Error("Expected a function")
    forward("stderr", "done")
    expect(answered).toEqual([[0, "stderr", "done"]])
  })

  it("turn byte streams into handles the other side reads from", () => {
    const sent = Readable.from([Buffer.from("bytes")])
    const received = new Readable({ read: () => undefined })

    const encoded = encodeResult({ body: sent }, (stream) => (stream === sent ? 7 : 0))
    const decoded = decodeResult(acrossTheWire(encoded), (stream) =>
      stream === 7 ? received : sent
    )

    expect(encoded).toEqual({ body: { $stream: 7 } })
    expect(decoded).toEqual({ body: received })
  })

  it("refuse functions and signals in a result, and streams in a callback", () => {
    expect(() => encodeResult(() => undefined, noStream)).toThrow("can't carry a function")
    expect(() => encodeResult(new AbortController().signal, noStream)).toThrow(
      "can't carry an abort"
    )
    expect(() => refusingCallbacks.signal(new AbortController().signal)).toThrow()
    expect(() => encodeValues([Readable.from([])], refusingCallbacks)).toThrow(
      "can't carry a stream"
    )
    expect(() => decodeValues([{ $stream: 1 }], refusingDecodeHooks)).toThrow(
      "can't carry a stream"
    )
    expect(() => decodeValues([{ $callback: 1 }], refusingDecodeHooks)).toThrow()
    expect(() => decodeValues([{ $signal: true }], refusingDecodeHooks)).toThrow()
    expect(decodeValues("not a list", refusingDecodeHooks)).toEqual([])
  })
})

describe("errors thrown on the runner", () => {
  it("come back as plain errors when their kind isn't known, keeping their fields", () => {
    const thrown = Object.assign(new Error("Permission denied"), { code: "EACCES", errno: -13 })

    const revived = reviveThrown(describeThrown(thrown))

    expect(revived).toBeInstanceOf(Error)
    expect(revived).toMatchObject({ message: "Permission denied", code: "EACCES", errno: -13 })
  })

  it("describe a thrown value that isn't an error", () => {
    expect(describeThrown("gone")).toEqual({ name: "Error", message: "gone", fields: {} })
  })
})
