import type { CheckoutService } from "@codevisor/worktrees"

import type { RuntimeErrorFields } from "./protocol.js"
import { checkoutMethodOf, SERVICE_METHODS, type ServiceMethod } from "./service-protocol.js"
import { describeThrown } from "./thrown-errors.js"
import { decodeValues, encodeResult } from "./wire-values.js"

export interface ServiceMethodContext {
  readonly checkouts: CheckoutService
  readonly callback: (ref: number) => (...args: ReadonlyArray<unknown>) => void
}

export type ServiceAnswer = { readonly result: unknown } | { readonly error: RuntimeErrorFields }

type AnyMethod = (...args: ReadonlyArray<unknown>) => Promise<unknown>

const serviceMethodNames: ReadonlySet<string> = new Set(SERVICE_METHODS)

export const isServiceMethod = (method: string): method is ServiceMethod =>
  serviceMethodNames.has(method)

export const answerService = async (
  context: ServiceMethodContext,
  method: ServiceMethod,
  params: unknown,
  signal: AbortSignal
): Promise<ServiceAnswer> => {
  try {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const run = context.checkouts[checkoutMethodOf(method)] as AnyMethod
    const args = decodeValues(argsOf(params), { callback: context.callback, signal: () => signal })
    return { result: encodeResult(await run(...args)) }
  } catch (cause) {
    const thrown = describeThrown(cause)
    return { error: { operation: method, message: thrown.message, thrown } }
  }
}

const argsOf = (params: unknown): unknown =>
  typeof params === "object" && params !== null && "args" in params ? params.args : []
