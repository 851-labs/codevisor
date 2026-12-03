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

export const encodeMessage = (message: object): Buffer => {
  const encoded = encoder.encode(withoutUndefinedFields(message))
  if (encoded.length > MAX_FRAME_BYTES) throw new Error("A runner message is too large to send")
  return encoded
}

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
      const payload = encodeMessage(message)
      const header = Buffer.allocUnsafe(HEADER_BYTES)
      header.writeUInt32BE(payload.length)
      connection.cork()
      connection.write(header)
      connection.write(payload)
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

const decodedOrUndefined = (frame: Buffer): unknown => {
  try {
    return decodeMessage(frame)
  } catch {
    return undefined
  }
}

const frameReader = (onFrame: (frame: Buffer) => void): ((chunk: Buffer) => boolean) => {
  let pending: Array<Buffer> = []
  let pendingBytes = 0
  let frameBytes: number | undefined

  const take = (bytes: number): Buffer => {
    const [first] = pending
    if (first !== undefined && first.length >= bytes) {
      pendingBytes -= bytes
      if (first.length === bytes) pending.shift()
      else pending[0] = first.subarray(bytes)
      return first.subarray(0, bytes)
    }
    pending = [Buffer.concat(pending, pendingBytes)]
    return take(bytes)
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
