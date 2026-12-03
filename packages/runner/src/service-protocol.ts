import { CHECKOUT_METHODS, type CheckoutMethod } from "@codevisor/worktrees"
import { Schema } from "effect"

import type { Request } from "./protocol.js"

export const RUNNER_SERVICES = { checkouts: CHECKOUT_METHODS } as const

export type RunnerServiceName = keyof typeof RUNNER_SERVICES

export type ServiceMethod = `checkouts.${CheckoutMethod}`

export const SERVICE_METHODS: ReadonlyArray<ServiceMethod> = CHECKOUT_METHODS.map(
  (method) => `checkouts.${method}` as const
)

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

export const checkoutMethodOf = (method: ServiceMethod): CheckoutMethod => {
  const name = method.slice("checkouts.".length)
  const found = CHECKOUT_METHODS.find((candidate) => candidate === name)
  if (found === undefined) throw new Error(`Unknown checkout method ${method}`)

  return found
}

export const serviceMethodName = (
  service: RunnerServiceName,
  method: CheckoutMethod
): ServiceMethod => `${service}.${method}`

export const keyedBy = <Key extends string, Value>(
  keys: ReadonlyArray<Key>,
  valueFor: (key: Key) => Value
): Readonly<Record<Key, Value>> =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  Object.fromEntries(keys.map((key) => [key, valueFor(key)])) as Record<Key, Value>
