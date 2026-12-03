import type { FileService } from "@codevisor/files"
import { FILE_METHODS } from "@codevisor/files"
import { CHECKOUT_METHODS, type CheckoutService } from "@codevisor/worktrees"

import type { RunnerLinks } from "./runner-links.js"
import {
  keyedBy,
  RUNNER_SERVICES,
  type RunnerServiceName,
  type ServiceMethod
} from "./service-protocol.js"
import { decodeResult, encodeValues } from "./wire-values.js"

export const runnerCheckouts = (links: () => RunnerLinks): CheckoutService =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  runnerService(links, "checkouts", CHECKOUT_METHODS) as unknown as CheckoutService

export const runnerFiles = (links: () => RunnerLinks): FileService =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  runnerService(links, "files", FILE_METHODS) as unknown as FileService

const runnerService = <Service extends RunnerServiceName>(
  links: () => RunnerLinks,
  service: Service,
  methods: (typeof RUNNER_SERVICES)[Service]
) =>
  keyedBy(
    methods,
    (method) =>
      (...args: ReadonlyArray<unknown>) =>
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        callService(links(), `${service}.${method}` as ServiceMethod, args)
  )

const callService = async (
  links: RunnerLinks,
  method: ServiceMethod,
  args: ReadonlyArray<unknown>
): Promise<unknown> => {
  const link = links.current()
  const result = await link.request(
    method,
    (holder) => ({
      args: encodeValues(args, {
        callback: holder.callback,
        signal: ignore,
        stream: link.streams.send
      })
    }),
    signalIn(args)
  )
  return decodeResult(result, link.streams.receive)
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
  if (Object.getPrototypeOf(value) !== Object.prototype) return undefined

  return signalIn(Object.values(value))
}
