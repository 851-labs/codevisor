import { Readable } from "node:stream"

import { Schema } from "effect"

import { describeThrown, reviveThrown, ThrownError } from "./thrown-errors.js"

export const STREAM_WINDOW_BYTES = 1024 * 1024
export const STREAM_CHUNK_BYTES = 256 * 1024

export const StreamMessages = [
  Schema.Struct({
    type: Schema.Literal("streamChunk"),
    stream: Schema.Number,
    data: Schema.String
  }),
  Schema.Struct({
    type: Schema.Literal("streamEnd"),
    stream: Schema.Number,
    error: Schema.optionalKey(ThrownError)
  }),
  Schema.Struct({
    type: Schema.Literal("streamCredit"),
    stream: Schema.Number,
    bytes: Schema.Number
  }),
  Schema.Struct({ type: Schema.Literal("streamCancel"), stream: Schema.Number })
] as const

export type StreamMessage = (typeof StreamMessages)[number]["Type"]

export interface ByteStreams {
  readonly send: (source: Readable) => number
  readonly receive: (stream: number) => Readable
  readonly handle: (message: StreamMessage) => void
  readonly closeAll: (cause: Error) => void
}

interface Sending {
  readonly grant: (bytes: number) => void
  readonly cancel: () => void
}

interface Receiving {
  readonly chunk: (data: Buffer) => void
  readonly end: (error: Error | undefined) => void
}

export const makeByteStreams = (post: (message: StreamMessage) => void): ByteStreams => {
  let nextStream = 0
  const sending = new Map<number, Sending>()
  const receiving = new Map<number, Receiving>()

  return {
    send: (source) => {
      nextStream += 1
      const stream = nextStream
      sending.set(
        stream,
        sendFrom(source, stream, post, () => sending.delete(stream))
      )
      return stream
    },
    receive: (stream) => {
      const { readable, receiver } = receiveInto(stream, post, () => receiving.delete(stream))
      receiving.set(stream, receiver)
      return readable
    },
    handle: (message) => {
      switch (message.type) {
        case "streamChunk":
          receiving.get(message.stream)?.chunk(Buffer.from(message.data, "base64"))
          return
        case "streamEnd":
          receiving
            .get(message.stream)
            ?.end(message.error === undefined ? undefined : reviveThrown(message.error))
          return
        case "streamCredit":
          sending.get(message.stream)?.grant(message.bytes)
          return
        case "streamCancel":
          sending.get(message.stream)?.cancel()
      }
    },
    closeAll: (cause) => {
      for (const sender of sending.values()) sender.cancel()
      for (const receiver of receiving.values()) receiver.end(cause)
    }
  }
}

const sendFrom = (
  source: Readable,
  stream: number,
  post: (message: StreamMessage) => void,
  forget: () => void
): Sending => {
  let credit = 0
  let open = true
  const finish = (error?: unknown): void => {
    if (!open) return
    open = false
    forget()
    source.off("data", forward)
    post({
      type: "streamEnd",
      stream,
      ...(error === undefined ? {} : { error: describeThrown(error) })
    })
  }
  const forward = (chunk: Buffer | string): void => {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk
    for (let offset = 0; offset < bytes.length; offset += STREAM_CHUNK_BYTES) {
      const data = bytes.subarray(offset, offset + STREAM_CHUNK_BYTES).toString("base64")
      post({ type: "streamChunk", stream, data })
    }
    credit -= bytes.length
    if (credit <= 0) source.pause()
  }
  source.pause()
  source.on("data", forward)
  source.once("end", () => finish())
  source.once("error", (cause) => finish(cause))
  source.once("close", () => finish(new Error("The stream closed before it finished")))
  return {
    grant: (bytes) => {
      credit += bytes
      if (credit > 0) source.resume()
    },
    cancel: () => {
      if (!open) return
      open = false
      forget()
      source.off("data", forward)
      source.destroy()
    }
  }
}

const receiveInto = (
  stream: number,
  post: (message: StreamMessage) => void,
  forget: () => void
): { readonly readable: Readable; readonly receiver: Receiving } => {
  let granted = 0
  let received = 0
  let open = true
  const close = (): boolean => {
    if (!open) return false
    open = false
    forget()
    return true
  }
  const readable = new Readable({
    read: () => {
      const outstanding = granted - received
      if (!open || outstanding >= STREAM_WINDOW_BYTES / 2) return
      granted += STREAM_WINDOW_BYTES - outstanding
      post({ type: "streamCredit", stream, bytes: STREAM_WINDOW_BYTES - outstanding })
    },
    destroy: (error, callback) => {
      if (close()) post({ type: "streamCancel", stream })
      callback(error)
    }
  })
  readable.on("error", () => undefined)
  return {
    readable,
    receiver: {
      chunk: (data) => {
        received += data.length
        readable.push(data)
      },
      end: (error) => {
        if (!close()) return
        if (error === undefined) readable.push(null)
        else readable.destroy(error)
      }
    }
  }
}
