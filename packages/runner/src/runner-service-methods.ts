import { CHECKOUT_METHODS, type CheckoutService } from "@codevisor/worktrees"
import { Effect } from "effect"

import {
  checkoutMethodOf,
  keyedBy,
  SERVICE_METHODS,
  serviceMethodName,
  type ServiceCall,
  type ServiceMethod
} from "./service-protocol.js"
import { decodeValues, encodeResult } from "./wire-values.js"

export interface ServiceMethodContext {
  readonly checkouts: CheckoutService
  readonly callback: (ref: number) => (...args: ReadonlyArray<unknown>) => void
}

export class ServiceFailure extends Error {
  constructor(
    readonly operation: string,
    readonly thrown: unknown
  ) {
    super(thrown instanceof Error ? thrown.message : String(thrown))
    this.name = "ServiceFailure"
  }
}

type ServiceHandler = (
  context: ServiceMethodContext,
  params: ServiceCall
) => Effect.Effect<unknown, ServiceFailure>

type AnyMethod = (...args: ReadonlyArray<unknown>) => Promise<unknown>

const checkoutHandler =
  (method: (typeof CHECKOUT_METHODS)[number]): ServiceHandler =>
  (context, { args }) =>
    Effect.tryPromise({
      try: async (signal) => {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        const run = context.checkouts[method] as AnyMethod
        const decoded = decodeValues(args, { callback: context.callback, signal: () => signal })
        return encodeResult(await run(...decoded))
      },
      catch: (cause) => new ServiceFailure(serviceMethodName("checkouts", method), cause)
    })

export const serviceMethods: Readonly<Record<ServiceMethod, ServiceHandler>> = keyedBy(
  SERVICE_METHODS,
  (method) => checkoutHandler(checkoutMethodOf(method))
)
