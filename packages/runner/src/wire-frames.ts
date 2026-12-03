import type { Duplex } from "node:stream"

import { Decoder, Encoder, type Options } from "cbor-x"

import type { RunnerTransport } from "./protocol.js"

export const MAX_FRAME_BYTES = 512 * 1024 * 1024
const HEADER_BYTES = 4

const cbor: Options = {
  useRecords: false,
  mapsAsObjects: true,
  variableMapSize: true,
  tagUint8Array: false
}
const encoder = new Encoder(cbor)
const decoder = new Decoder(cbor)

const SPLIT_BYTES_FROM = 16 * 1024
const EMPTY_BYTES = new Uint8Array(0)

export const encodeFrame = (message: object): ReadonlyArray<Uint8Array> => {
  const cleaned = withoutUndefinedFields(message)
  const trailing = trailingBytes(cleaned)
  const pieces =
    trailing === undefined
      ? [encoder.encode(cleaned)]
      : withBytesAfter(
          encoder.encode({ ...trailing.message, [trailing.key]: EMPTY_BYTES }),
          trailing.bytes
        )
  const length = pieces.reduce((total, piece) => total + piece.length, 0)
  if (length > MAX_FRAME_BYTES) throw new Error("A runner message is too large to send")
  const header = Buffer.allocUnsafe(HEADER_BYTES)
  header.writeUInt32BE(length)
  return [header, ...pieces]
}

export const encodeMessage = (message: object): Buffer =>
  Buffer.concat(encodeFrame(message).slice(1))

export const decodeMessage = (frame: Buffer): unknown => decoder.decode(frame)

export const framedTransport = (connection: Duplex): RunnerTransport => {
  const listeners: Array<(message: unknown) => void> = []
  const readFrames = frameReader((frame) => {
    const message = decodedOrUndefined(frame)
    if (message === undefined) {
      connection.destroy()
      return
    }
    for (const listener of listeners) listener(message)
  })
  connection.on("data", (chunk: Buffer) => {
    if (!readFrames(chunk)) connection.destroy()
  })
  connection.once("end", () => connection.end())
  connection.on("error", () => undefined)
  return {
    send: (message) => {
      if (!connection.writable) return
      const pieces = encodeFrame(message)
      connection.cork()
      for (const piece of pieces) connection.write(piece)
      connection.uncork()
    },
    onMessage: (listener) => {
      listeners.push(listener)
    },
    onClose: (listener) => {
      if (connection.closed) queueMicrotask(listener)
      else connection.once("close", () => listener())
    },
    close: () => {
      connection.end()
    }
  }
}

interface TrailingBytes {
  readonly message: Readonly<Record<string, unknown>>
  readonly key: string
  readonly bytes: Uint8Array
}

const trailingBytes = (message: unknown): TrailingBytes | undefined => {
  if (!isPlainObject(message)) return undefined
  const key = Object.keys(message).at(-1)
  if (key === undefined) return undefined
  const bytes = message[key]
  if (!(bytes instanceof Uint8Array) || bytes.length < SPLIT_BYTES_FROM) return undefined
  return { message, key, bytes }
}

const withBytesAfter = (encoded: Uint8Array, bytes: Uint8Array): ReadonlyArray<Uint8Array> => [
  encoded.subarray(0, encoded.length - 1),
  byteStringHead(bytes.length),
  bytes
]

const byteStringHead = (length: number): Buffer => {
  if (length <= 0xffff) {
    const head = Buffer.allocUnsafe(3)
    head[0] = 0x59
    head.writeUInt16BE(length, 1)
    return head
  }
  const head = Buffer.allocUnsafe(5)
  head[0] = 0x5a
  head.writeUInt32BE(length, 1)
  return head
}

const decodedOrUndefined = (frame: Buffer): unknown => {
  try {
    return decodeMessage(frame)
  } catch {
    return undefined
  }
}

const frameReader = (onFrame: (frame: Buffer) => void): ((chunk: Buffer) => boolean) => {
  const pending: Array<Buffer> = []
  let pendingBytes = 0
  let frameBytes: number | undefined

  const takeFrom = (piece: Buffer, bytes: number): Buffer => {
    if (bytes === piece.length) pending.shift()
    else pending[0] = piece.subarray(bytes)
    return piece.subarray(0, bytes)
  }

  const take = (bytes: number): Buffer => {
    pendingBytes -= bytes
    const [first] = pending
    if (first !== undefined && first.length >= bytes) return takeFrom(first, bytes)

    const taken = Buffer.allocUnsafe(bytes)
    let filled = 0
    for (let piece = pending[0]; piece !== undefined && filled < bytes; piece = pending[0]) {
      filled += takeFrom(piece, Math.min(piece.length, bytes - filled)).copy(taken, filled)
    }
    return taken
  }

  return (chunk) => {
    pending.push(chunk)
    pendingBytes += chunk.length
    for (;;) {
      if (frameBytes === undefined) {
        if (pendingBytes < HEADER_BYTES) return true
        frameBytes = take(HEADER_BYTES).readUInt32BE(0)
        if (frameBytes > MAX_FRAME_BYTES) return false
      }
      if (pendingBytes < frameBytes) return true
      const frame = take(frameBytes)
      frameBytes = undefined
      onFrame(frame)
    }
  }
}

const withoutUndefinedFields = (value: unknown): unknown => {
  if (Array.isArray(value)) return mapChanged(value)
  if (!isPlainObject(value)) return value

  let copy: Record<string, unknown> | undefined
  for (const key of Object.keys(value)) {
    const field = value[key]
    if (field === undefined) {
      copy ??= copyBefore(value, key)
      continue
    }
    const cleaned = withoutUndefinedFields(field)
    if (copy === undefined && cleaned === field) continue
    copy ??= copyBefore(value, key)
    copy[key] = cleaned
  }
  return copy ?? value
}

const mapChanged = (values: ReadonlyArray<unknown>): ReadonlyArray<unknown> => {
  const cleaned = values.map(withoutUndefinedFields)
  return cleaned.every((value, index) => value === values[index]) ? values : cleaned
}

const copyBefore = (
  value: Readonly<Record<string, unknown>>,
  stop: string
): Record<string, unknown> => {
  const copy: Record<string, unknown> = {}
  for (const key of Object.keys(value)) {
    if (key === stop) return copy
    copy[key] = value[key]
  }
  return copy
}

export const isPlainObject = (value: unknown): value is Readonly<Record<string, unknown>> => {
  if (typeof value !== "object" || value === null) return false

  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}
