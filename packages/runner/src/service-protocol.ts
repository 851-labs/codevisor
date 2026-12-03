import { FILE_METHODS } from "@codevisor/files"
import { CHECKOUT_METHODS } from "@codevisor/worktrees"
import { Schema } from "effect"

import type { Request } from "./protocol.js"

export const RUNNER_SERVICES = { checkouts: CHECKOUT_METHODS, files: FILE_METHODS } as const

export type RunnerServiceName = keyof typeof RUNNER_SERVICES

type MethodOf<Service extends RunnerServiceName> = (typeof RUNNER_SERVICES)[Service][number]

export type ServiceMethod = {
  readonly [Service in RunnerServiceName]: `${Service}.${MethodOf<Service>}`
}[RunnerServiceName]

export const SERVICE_METHODS: ReadonlyArray<ServiceMethod> = [
  ...CHECKOUT_METHODS.map((method) => `checkouts.${method}` as const),
  ...FILE_METHODS.map((method) => `files.${method}` as const)
]

export interface ServiceCall {
  readonly args: ReadonlyArray<unknown>
}

export type ServiceRequests = Record<ServiceMethod, Request<ServiceCall, unknown>>

export const ServiceMessages = [
  Schema.Struct({
    type: Schema.Literal("callback"),
    ref: Schema.Number,
    args: Schema.Array(Schema.Unknown)
  })
] as const

export interface ServiceTarget {
  readonly service: RunnerServiceName
  readonly method: string
}

export const serviceTarget = (method: ServiceMethod): ServiceTarget => {
  const dot = method.indexOf(".")
  const service = method.slice(0, dot)
  if (service !== "checkouts" && service !== "files")
    throw new Error(`Unknown runner service ${method}`)

  return { service, method: method.slice(dot + 1) }
}

export const keyedBy = <Key extends string, Value>(
  keys: ReadonlyArray<Key>,
  valueFor: (key: Key) => Value
): Readonly<Record<Key, Value>> =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  Object.fromEntries(keys.map((key) => [key, valueFor(key)])) as Record<Key, Value>
