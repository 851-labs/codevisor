import type { IncomingMessage, ServerResponse } from "node:http"

import { decode } from "@codevisor/api"
import { Effect, type Schema } from "effect"

export class HttpFailure extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
    readonly details?: Readonly<Record<string, unknown>>
  ) {
    super(message)
  }
}

/* v8 ignore next */
export const failureMessage = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)

export const run = <A, E>(effect: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(effect)

export const readJson = async (request: IncomingMessage): Promise<unknown> => {
  const chunks: Array<Buffer> = []
  for await (const chunk of request) {
    /* v8 ignore next */
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  const raw = Buffer.concat(chunks).toString("utf8")
  if (raw.length === 0) {
    return {}
  }
  try {
    return JSON.parse(raw) as unknown
  } catch {
    throw new HttpFailure(400, "Request body must be valid JSON")
  }
}

export const readSchema = async <S extends Schema.ConstraintDecoder<unknown>>(
  request: IncomingMessage,
  schema: S
): Promise<S["Type"]> => {
  try {
    return decode(schema)(await readJson(request))
  } catch (cause) {
    throw new HttpFailure(400, failureMessage(cause))
  }
}

export const writeJson = (response: ServerResponse, status: number, body: unknown): void => {
  if (status === 204) {
    response.writeHead(status)
    response.end()
    return
  }
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" })
  response.end(JSON.stringify(body))
}

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? Reflect.get(value, key)
    : undefined

export const stringField = (value: unknown, key: string): string | undefined => {
  const found = field(value, key)
  return typeof found === "string" ? found : undefined
}

export const errorCode = (error: unknown): unknown => field(error, "code")

export type ByteRange = { readonly start: number; readonly end: number }

export const requestedByteRange = (
  header: string | undefined,
  size: number
): ByteRange | "invalid" | undefined => {
  if (header === undefined) return undefined
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (match === null || size <= 0) return "invalid"
  /* v8 ignore next */
  const startText = match[1] ?? ""
  /* v8 ignore next */
  const endText = match[2] ?? ""
  if (startText.length === 0) {
    const suffix = Number(endText)
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return "invalid"
    return { start: Math.max(0, size - suffix), end: size - 1 }
  }
  const start = Number(startText)
  const requestedEnd = endText.length === 0 ? size - 1 : Number(endText)
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(requestedEnd) ||
    start < 0 ||
    start >= size ||
    requestedEnd < start
  ) {
    return "invalid"
  }
  return { start, end: Math.min(requestedEnd, size - 1) }
}

const localhostAddresses = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"])

export const isDirectLocalRequest = (request: IncomingMessage): boolean => {
  if (!localhostAddresses.has(request.socket.remoteAddress ?? "")) return false
  return !Object.keys(request.headers).some(
    (name) =>
      name === "forwarded" ||
      name === "via" ||
      name === "x-real-ip" ||
      name.startsWith("x-forwarded-")
  )
}

export class BoundedBody {
  private readonly chunks: Buffer[] = []
  private size = 0

  constructor(private readonly maxBytes: number) {}

  accept(chunk: Buffer): boolean {
    this.size += Buffer.byteLength(chunk)
    if (this.size > this.maxBytes) return false
    this.chunks.push(Buffer.from(chunk))
    return true
  }

  bytes(): Buffer<ArrayBuffer> {
    return Buffer.concat(this.chunks)
  }

  text(): string {
    return this.bytes().toString("utf8")
  }
}
