import { shellQuote, type ExecResult, type SandboxProvider } from "@codevisor/sandboxes/core"

export const SANDBOX_SERVER_PORT = 49361
export const CLOUD_ORIGIN = { machineId: "codevisor-cloud", machineName: "Codevisor Cloud" }

export interface SandboxReach {
  readonly request: (method: string, path: string, body?: unknown) => Promise<unknown>
  readonly putBytes: (path: string, bytes: Uint8Array) => Promise<void>
  readonly invoke: (tool: string, args: unknown) => Promise<unknown>
}

export class SandboxReachError extends Error {
  override readonly name = "SandboxReachError"
}

const requestTimeoutMs = 5 * 60 * 1000

export const sandboxReach = (
  provider: SandboxProvider,
  providerMachineId: string
): SandboxReach => {
  const curl = async (script: string, stdin: string, what: string): Promise<string> => {
    const result = await provider.exec(providerMachineId, {
      script,
      stdin,
      timeoutMs: requestTimeoutMs
    })
    if (result.exitCode !== 0)
      throw new SandboxReachError(`${what} failed on the sandbox: ${failureOf(result)}`)
    return result.stdout
  }
  const request = async (method: string, path: string, body?: unknown): Promise<unknown> =>
    parsed(await curl(jsonScript(method, path), JSON.stringify(body ?? {}), `${method} ${path}`))
  return {
    request,
    putBytes: async (path, bytes) => {
      await curl(bytesScript(path), base64(bytes), `PUT ${path}`)
    },
    invoke: async (tool, args) => {
      const answer = await request("POST", "/v1/gateway/invoke", {
        path: tool,
        args,
        origin: CLOUD_ORIGIN
      })
      return toolResult(answer)
    }
  }
}

const loopback = (path: string): string =>
  shellQuote(`http://127.0.0.1:${SANDBOX_SERVER_PORT}${path}`)

const jsonScript = (method: string, path: string): string =>
  `curl -sS --fail-with-body -X ${shellQuote(method)} -H 'content-type: application/json' --data-binary @- ${loopback(path)}`

const bytesScript = (path: string): string =>
  `base64 -d | curl -sS --fail-with-body -X PUT -H 'content-type: application/gzip' --data-binary @- ${loopback(path)}`

const parsed = (stdout: string): unknown => {
  if (stdout.trim() === "") return undefined
  try {
    return JSON.parse(stdout) as unknown
  } catch {
    throw new SandboxReachError("The sandbox answered with something that isn't JSON")
  }
}

const toolResult = (answer: unknown): unknown => {
  const result = field(answer, "result")
  const content = field(result, "content")
  const first: unknown = Array.isArray(content) ? content[0] : undefined
  const text = field(first, "text")
  if (typeof text !== "string") return result
  try {
    return JSON.parse(text) as unknown
  } catch {
    return text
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

export const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined

const base64 = (bytes: Uint8Array): string => {
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}
