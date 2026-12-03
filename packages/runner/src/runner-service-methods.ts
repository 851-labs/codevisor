import type { Readable } from "node:stream"

import type { FileService } from "@codevisor/files"
import type { CheckoutService } from "@codevisor/worktrees"

import type { ByteStreams } from "./byte-streams.js"
import type { RuntimeErrorFields } from "./protocol.js"
import { SERVICE_METHODS, serviceTarget, type ServiceMethod } from "./service-protocol.js"
import { describeThrown } from "./thrown-errors.js"
import { decodeValues, encodeResult } from "./wire-values.js"

export interface ServiceMethodContext {
  readonly checkouts: CheckoutService
  readonly files: FileService
  readonly streams: Pick<ByteStreams, "send" | "receive">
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
  const received: Array<Readable> = []
  try {
    const run = methodFor(context, method)
    const args = decodeValues(argsOf(params), {
      callback: context.callback,
      signal: () => signal,
      stream: (stream) => {
        const readable = context.streams.receive(stream)
        received.push(readable)
        return readable
      }
    })
    return { result: encodeResult(await run(...args), context.streams.send) }
  } catch (cause) {
    const thrown = describeThrown(cause)
    return { error: { operation: method, message: thrown.message, thrown } }
  } finally {
    for (const readable of received) if (!readable.readableEnded) readable.destroy()
  }
}

const methodFor = (context: ServiceMethodContext, method: ServiceMethod): AnyMethod => {
  const target = serviceTarget(method)
  const service: Readonly<Record<string, unknown>> = context[target.service]
  const run = service[target.method]
  if (typeof run !== "function") throw new Error(`Unknown runner method ${method}`)
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return run as AnyMethod
}

const argsOf = (params: unknown): unknown =>
  typeof params === "object" && params !== null && "args" in params ? params.args : []
