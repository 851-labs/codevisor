import { Buffer } from "node:buffer"

import { SANDBOX_SERVER_PORT, shellQuote } from "./bootstrap.js"
import type { ExecRequest, ExecResult, MachinePlatform, SandboxProvider } from "./provider.js"
import { windowsLoopback } from "./windows-loopback.js"

export interface SandboxRemote {
  readonly request: (method: string, path: string, body?: unknown) => Promise<unknown>
  readonly putBytes: (path: string, bytes: Uint8Array) => Promise<void>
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
      throw new SandboxRemoteError(`${method} ${path} failed on the sandbox: ${failureOf(result)}`)
    return result.stdout
  }
  const request = async (method: string, path: string, body?: unknown): Promise<unknown> =>
    parsed(await send(method, path, JSON.stringify(body ?? {})))
  return {
    request,
    putBytes: async (path, bytes) => {
      await send("PUT", path, Buffer.from(bytes).toString("base64"), true)
    }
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

const failureOf = (result: ExecResult): string => {
  let answered = ""
  try {
    const error = field(JSON.parse(result.stdout) as unknown, "error")
    const message = typeof error === "string" ? error : field(error, "message")
    answered = typeof message === "string" ? message : ""
  } catch {
    answered = ""
  }
  return [result.stderr.trim(), answered].filter((part) => part !== "").join(": ")
}

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined
