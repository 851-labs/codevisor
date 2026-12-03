import { duplexPair, type Duplex } from "node:stream"
import { setImmediate as nextTurn } from "node:timers/promises"

import { Encoder } from "cbor-x"
import { describe, expect, it } from "vitest"

import type { RunnerTransport } from "./protocol.js"
import {
  decodeMessage,
  encodeFrame,
  encodeMessage,
  framedTransport,
  MAX_FRAME_BYTES
} from "./wire-frames.js"

const received = (transport: RunnerTransport): Array<unknown> => {
  const messages: Array<unknown> = []
  transport.onMessage((message) => messages.push(message))
  return messages
}

const closed = (transport: RunnerTransport): Promise<void> =>
  new Promise((resolve) => transport.onClose(resolve))

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) await nextTurn()
}

const framed = (frame: Buffer): Buffer => {
  const header = Buffer.alloc(4)
  header.writeUInt32BE(frame.length)
  return Buffer.concat([header, frame])
}

const sameBytes = (actual: unknown, expected: Uint8Array): boolean =>
  actual instanceof Uint8Array && Buffer.compare(actual, expected) === 0

const decodedChunk = (encoded: Buffer, stream: number, data: Uint8Array): void => {
  const decoded = decodeMessage(encoded)
  expect(decoded).toMatchObject({ type: "streamChunk", stream })
  expect(Object.keys(decoded ?? {}).toSorted()).toEqual(["data", "stream", "type"])
  expect(isObject(decoded) && sameBytes(decoded.data, data)).toBe(true)
}

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null

const connected = (): readonly [RunnerTransport, Duplex] => {
  const [near, far] = duplexPair()
  return [framedTransport(near), far]
}

describe("messages between the server and the runner", () => {
  it("carry bytes as bytes, without growing them", () => {
    const data = Buffer.alloc(1024 * 1024, 7)

    const encoded = encodeMessage({ type: "streamChunk", stream: 1, data })

    expect(encoded.length).toBeLessThan(data.length + 64)
    decodedChunk(encoded, 1, data)
  })

  it("write large bytes in the same standard form as small ones", () => {
    for (const size of [100, 64 * 1024, 70_000]) {
      const data = Buffer.alloc(size, 9)

      const frame = Buffer.concat(encodeFrame({ type: "streamChunk", stream: 2, data }))

      expect(frame.readUInt32BE(0)).toBe(frame.length - 4)
      const standard = new Encoder({ useRecords: false, variableMapSize: true }).encode({
        type: "streamChunk",
        stream: 2,
        data
      })
      expect(sameBytes(frame.subarray(4), standard)).toBe(true)
      decodedChunk(frame.subarray(4), 2, data)
    }
  })

  it("leave out fields that have no value, as if they were never set", () => {
    const message = { type: "response", id: 1, result: undefined, nested: [{ a: undefined, b: 2 }] }

    expect(decodeMessage(encodeMessage(message))).toStrictEqual({
      type: "response",
      id: 1,
      nested: [{ b: 2 }]
    })
    expect(message.result).toBeUndefined()
    expect(Object.keys(message)).toContain("result")
  })

  it("arrive whole and in order however the connection splits them", async () => {
    const [near, far] = connected()
    const messages = received(near)
    const sent = [{ type: "ack", seq: 1 }, { type: "event", text: "é".repeat(70_000) }, { n: 3 }]
    const bytes = Buffer.concat(sent.map((message) => framed(encodeMessage(message))))

    for (let offset = 0; offset < bytes.length; offset += 1000) {
      far.write(bytes.subarray(offset, offset + 1000))
    }
    await settle()

    expect(messages).toEqual(sent)
  })

  it("reach the other end of a connection both ways", async () => {
    const [left, right] = duplexPair()
    const server = framedTransport(left)
    const runner = framedTransport(right)
    const atRunner = received(runner)
    const atServer = received(server)

    server.send({ type: "request", id: 1 })
    runner.send({ type: "response", id: 1, result: Buffer.from("done") })
    await settle()

    expect(atRunner).toEqual([{ type: "request", id: 1 }])
    expect(atServer).toEqual([{ type: "response", id: 1, result: Buffer.from("done") }])
  })

  it("close the connection when the other end announces a message too large to accept", async () => {
    const [near, far] = connected()
    const messages = received(near)
    const header = Buffer.alloc(4)
    header.writeUInt32BE(MAX_FRAME_BYTES + 1)

    far.write(header)

    await closed(near)
    expect(messages).toEqual([])
  })

  it("close the connection when a message can't be read", async () => {
    const [near, far] = connected()

    far.write(framed(Buffer.from([0xff, 0xff, 0xff])))

    await closed(near)
  })

  it("tell both ends when either one closes", async () => {
    const [left, right] = duplexPair()
    const server = framedTransport(left)
    const runner = framedTransport(right)

    server.close()

    await Promise.all([closed(server), closed(runner)])
  })
})
