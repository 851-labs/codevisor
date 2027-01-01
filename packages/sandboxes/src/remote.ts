import { Buffer } from "node:buffer"

import { SANDBOX_SERVER_PORT, shellQuote } from "./bootstrap.js"
import { beginDetached, detachedState, lookAtDetached } from "./detached-request.js"
import { linuxBatch } from "./linux-batch.js"
import type { ExecRequest, ExecResult, MachinePlatform, SandboxProvider } from "./provider.js"
import { windowsBatch, windowsLoopback } from "./windows-loopback.js"

export type SandboxBatchRequest = {
  readonly path: string
  readonly optional?: boolean
} & (
  | { readonly method: "PUT" | "POST"; readonly body?: unknown; readonly bytes?: never }
  | { readonly method: "PUT"; readonly bytes: Uint8Array; readonly body?: never }
)

export interface SandboxBatchResult {
  readonly failedSteps: ReadonlyArray<string>
  readonly lastReply: unknown
}

export interface SandboxRemote {
  readonly batch?: (requests: ReadonlyArray<SandboxBatchRequest>) => Promise<SandboxBatchResult>
  readonly request: (method: string, path: string, body?: unknown) => Promise<unknown>
  readonly putBytes: (path: string, bytes: Uint8Array) => Promise<void>
  readonly slowly?: SlowRequests
}

export type SlowAnswer =
  | { readonly state: "running" }
  | { readonly state: "answered"; readonly reply: unknown }

export interface SlowRequests {
  readonly begin: (
    name: string,
    method: string,
    path: string,
    body?: unknown
  ) => Promise<SlowAnswer>
  readonly look: (name: string) => Promise<SlowAnswer>
}

interface RemoteMachine {
  readonly providerMachineId?: string | undefined
  readonly platform?: MachinePlatform | undefined
}

export class SandboxRemoteError extends Error {
  override readonly name = "SandboxRemoteError"
}

const requestTimeoutMs = 5 * 60 * 1000

export const sandboxRemote = (provider: SandboxProvider, machine: RemoteMachine): SandboxRemote => {
  const { providerMachineId } = machine
  if (providerMachineId === undefined)
    throw new SandboxRemoteError("The sandbox has no provider machine.")
  const command = machine.platform === "win32" ? windowsLoopback : unixLoopback
  const send = async (
    method: string,
    path: string,
    stdin: string,
    binary = false
  ): Promise<string> => {
    const result = await provider.exec(providerMachineId, {
      ...command(method, path, binary),
      stdin,
      timeoutMs: requestTimeoutMs
    })
    if (result.exitCode !== 0)
      throw new SandboxRemoteError(
        `${method} ${path} failed on the sandbox: ${failureOf(provider, result)}`
      )
    return result.stdout
  }
  const request = async (method: string, path: string, body?: unknown): Promise<unknown> =>
    parsed(await send(method, path, JSON.stringify(body ?? {})))
  return {
    request,
    ...batchTransport(provider, providerMachineId, machine.platform),
    ...(machine.platform === "win32" ? {} : { slowly: slowRequests(provider, providerMachineId) }),
    putBytes: async (path, bytes) => {
      await send("PUT", path, Buffer.from(bytes).toString("base64"), true)
    }
  }
}

const slowRequests = (provider: SandboxProvider, id: string): SlowRequests => {
  const answer = async (request: ExecRequest, what: string): Promise<SlowAnswer> => {
    const detached = detachedState(await provider.exec(id, request))
    if (detached.state === "running") return detached
    if (detached.result.exitCode !== 0)
      throw new SandboxRemoteError(
        `${what} failed on the sandbox: ${failureOf(provider, detached.result)}`
      )
    return { state: "answered", reply: parsed(detached.result.stdout) }
  }
  return {
    begin: (name, method, path, body) =>
      answer(beginDetached(name, { method, path, body }), `${method} ${path}`),
    look: (name) => answer(lookAtDetached(name), name)
  }
}

const batchTransport = (provider: SandboxProvider, id: string, platform?: MachinePlatform) => {
  if (platform === "linux") return { batch: batchSender(provider, id, linuxBatch, "Linux") }
  if (platform === "win32") return { batch: batchSender(provider, id, windowsBatch, "Windows") }
  return {}
}

const batchSender =
  (provider: SandboxProvider, id: string, command: typeof windowsBatch, system: string) =>
  async (requests: ReadonlyArray<SandboxBatchRequest>): Promise<SandboxBatchResult> => {
    const result = await provider.exec(id, {
      ...command(requests),
      timeoutMs: requestTimeoutMs
    })
    if (result.exitCode !== 0)
      throw new SandboxRemoteError(
        `Error syncing the ${system} sandbox. ` + failureOf(provider, result)
      )
    const response = parsed(result.stdout)
    const failedSteps = field(response, "failedSteps")
    const reply = field(response, "reply")
    if (!Array.isArray(failedSteps) || typeof reply !== "string")
      throw new SandboxRemoteError(`The ${system} sandbox returned an incomplete sync result.`)
    return {
      failedSteps: failedSteps.filter((message) => typeof message === "string"),
      lastReply: parsed(reply)
    }
  }

const unixLoopback = (method: string, path: string, binary: boolean): ExecRequest => {
  const url = shellQuote(`http://127.0.0.1:${SANDBOX_SERVER_PORT}${path}`)
  const decode = binary ? "base64 -d | " : ""
  const type = binary ? "application/gzip" : "application/json"
  return {
    script: `${decode}curl -sS --fail-with-body -X ${shellQuote(method)} -H 'content-type: ${type}' --data-binary @- ${url}`
  }
}

const parsed = (stdout: string): unknown => {
  if (stdout.trim() === "") return undefined
  try {
    return JSON.parse(stdout) as unknown
  } catch {
    throw new SandboxRemoteError("The sandbox answered with something that isn't JSON")
  }
}

const failureOf = (provider: SandboxProvider, result: ExecResult): string => {
  const name = provider.definition.displayName
  if (result.exitCode === 124)
    return `${name} timed out after ${requestTimeoutMs / 60_000} minutes waiting for the sandbox command to finish.`
  let answered = ""
  try {
    const error = field(JSON.parse(result.stdout) as unknown, "error")
    const message = typeof error === "string" ? error : field(error, "message")
    answered = typeof message === "string" ? message : ""
  } catch {
    answered = ""
  }
  const message = [result.stderr.trim(), answered].filter((part) => part !== "").join(": ")
  return message || `${name} reported exit ${result.exitCode} without an error message.`
}

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined
