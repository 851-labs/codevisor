import { CHECKOUT_METHODS, type CheckoutService } from "@codevisor/worktrees"

import type { RunnerLinks } from "./runner-links.js"
import { keyedBy, serviceMethodName, type ServiceMethod } from "./service-protocol.js"
import { decodeResult, encodeValues } from "./wire-values.js"

export const runnerCheckouts = (links: () => RunnerLinks): CheckoutService => {
  const methods = keyedBy(
    CHECKOUT_METHODS,
    (method) =>
      (...args: ReadonlyArray<unknown>) =>
        callService(links(), serviceMethodName("checkouts", method), args)
  )
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return methods as unknown as CheckoutService
}

const callService = async (
  links: RunnerLinks,
  method: ServiceMethod,
  args: ReadonlyArray<unknown>
): Promise<unknown> => {
  const result = await links
    .current()
    .request(
      method,
      (holder) => ({ args: encodeValues(args, { callback: holder.callback, signal: ignore }) }),
      signalIn(args)
    )
  return decodeResult(result)
}

const ignore = (): void => undefined

const signalIn = (values: ReadonlyArray<unknown>): AbortSignal | undefined => {
  for (const value of values) {
    const found = findSignal(value)
    if (found !== undefined) return found
  }
  return undefined
}

const findSignal = (value: unknown): AbortSignal | undefined => {
  if (value instanceof AbortSignal) return value
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined

  return signalIn(Object.values(value))
}
