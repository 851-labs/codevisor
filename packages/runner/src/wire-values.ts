import { Readable } from "node:stream"

export interface EncodeHooks {
  readonly callback: (callback: (...args: ReadonlyArray<unknown>) => unknown) => number
  readonly signal: (signal: AbortSignal) => void
  readonly stream: (source: Readable) => number
}

export interface DecodeHooks {
  readonly callback: (ref: number) => (...args: ReadonlyArray<unknown>) => void
  readonly signal: () => AbortSignal
  readonly stream: (stream: number) => Readable
}

export const encodeValues = (
  values: ReadonlyArray<unknown>,
  hooks: EncodeHooks
): ReadonlyArray<unknown> => values.map((value) => encodeValue(value, hooks))

export const decodeValues = (values: unknown, hooks: DecodeHooks): ReadonlyArray<unknown> =>
  Array.isArray(values) ? values.map((value) => decodeValue(value, hooks)) : []

export const encodeResult = (value: unknown, stream: EncodeHooks["stream"]): unknown =>
  encodeValue(value, { ...refusingCallbacks, stream })

export const decodeResult = (value: unknown, stream: DecodeHooks["stream"]): unknown =>
  decodeValue(value, { ...refusingDecodeHooks, stream })

const encodeValue = (value: unknown, hooks: EncodeHooks): unknown => {
  if (value === undefined) return { $undefined: true }
  if (typeof value === "function") return { $callback: hooks.callback(asCallback(value)) }
  if (value instanceof AbortSignal) return signalMarker(value, hooks)
  if (value instanceof Readable) return { $stream: hooks.stream(value) }
  if (value instanceof Uint8Array) return { $bytes: Buffer.from(value).toString("base64") }
  if (value instanceof Date) return { $date: value.toISOString() }
  if (value instanceof Set) return { $set: [...value].map((item) => encodeValue(item, hooks)) }
  if (Array.isArray(value)) return value.map((item) => encodeValue(item, hooks))
  if (isPlainObject(value)) return encodeObject(value, hooks)
  return value
}

const decodeValue = (value: unknown, hooks: DecodeHooks): unknown => {
  if (Array.isArray(value)) return value.map((item) => decodeValue(item, hooks))
  if (!isPlainObject(value)) return value
  if (value.$undefined === true) return undefined
  if (typeof value.$callback === "number") return hooks.callback(value.$callback)
  if (value.$signal === true) return hooks.signal()
  if (typeof value.$stream === "number") return hooks.stream(value.$stream)
  if (typeof value.$bytes === "string") return Buffer.from(value.$bytes, "base64")
  if (typeof value.$date === "string") return new Date(value.$date)
  if (Array.isArray(value.$set)) return new Set(value.$set.map((item) => decodeValue(item, hooks)))
  return decodeObject(value, hooks)
}

const signalMarker = (signal: AbortSignal, hooks: EncodeHooks): { readonly $signal: true } => {
  hooks.signal(signal)
  return { $signal: true }
}

const encodeObject = (
  value: Readonly<Record<string, unknown>>,
  hooks: EncodeHooks
): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(value)
      .filter(([, field]) => field !== undefined)
      .map(([key, field]) => [key, encodeValue(field, hooks)])
  )

const decodeObject = (
  value: Readonly<Record<string, unknown>>,
  hooks: DecodeHooks
): Record<string, unknown> =>
  Object.fromEntries(Object.entries(value).map(([key, field]) => [key, decodeValue(field, hooks)]))

const isPlainObject = (value: unknown): value is Readonly<Record<string, unknown>> => {
  if (typeof value !== "object" || value === null) return false

  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const asCallback = (value: unknown) => value as (...args: ReadonlyArray<unknown>) => unknown

export const refusingCallbacks: EncodeHooks = {
  callback: () => {
    throw new Error("A runner result can't carry a function")
  },
  signal: () => {
    throw new Error("A runner result can't carry an abort signal")
  },
  stream: () => {
    throw new Error("A runner callback can't carry a stream")
  }
}

export const refusingDecodeHooks: DecodeHooks = {
  callback: () => {
    throw new Error("A runner result can't carry a function")
  },
  signal: () => {
    throw new Error("A runner result can't carry an abort signal")
  },
  stream: () => {
    throw new Error("A runner callback can't carry a stream")
  }
}
