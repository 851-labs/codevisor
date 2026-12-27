import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { Schema } from "effect"

import { errorCode, isRecord } from "../unknown-values.js"
import { apiFetch, readCloudEndpoints, type FetchLike } from "./cloud-endpoints.js"
import { cloudOriginAllowed } from "./cloud-origin-policy.js"

const StoredCloud = Schema.Struct({
  serverUrl: Schema.String,
  deviceId: Schema.String,
  publicKey: Schema.String,
  secretKey: Schema.String,
  apiKey: Schema.String
})
export type CloudMachineIdentity = typeof StoredCloud.Type
const decodeCloud = Schema.decodeUnknownOption(StoredCloud)

export class CloudSandboxError extends Error {
  override readonly name = "CloudSandboxError"

  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
    readonly details?: Readonly<Record<string, unknown>>,
    options?: ErrorOptions
  ) {
    super(message, options)
  }
}

export const CLOUD_UNREACHABLE = "cloudUnreachable"
export const CLOUD_TIMED_OUT = "cloudTimedOut"

const requestTimeoutMs = 60_000
const uploadTimeoutMs = 3 * 60_000

export interface CloudSandboxClient {
  readonly identity: () => Promise<CloudMachineIdentity | undefined>
  readonly request: (method: string, path: string, body?: unknown) => Promise<unknown>
  readonly exchange: (
    method: string,
    path: string,
    body?: unknown
  ) => Promise<{ readonly status: number; readonly body: unknown }>
  readonly putText: (path: string, text: string) => Promise<void>
  readonly getBytes: (path: string) => Promise<Uint8Array>
  readonly putBytes: (path: string, bytes: Uint8Array) => Promise<void>
}

export const makeCloudSandboxClient = (options: {
  readonly dataDir: string
  readonly fetch?: FetchLike
  readonly env?: Readonly<Record<string, string | undefined>>
}): CloudSandboxClient => {
  const env = options.env ?? process.env
  const base: FetchLike = options.fetch ?? ((input, init) => fetch(input, init))
  const identity = async (): Promise<CloudMachineIdentity | undefined> => {
    let raw: string
    try {
      raw = await readFile(join(options.dataDir, "cloud.json"), "utf8")
    } catch (cause) {
      if (errorCode(cause) === "ENOENT") return undefined
      throw cause
    }
    const stored = decodeCloud(JSON.parse(raw))
    if (stored._tag === "None" || !cloudOriginAllowed(stored.value.serverUrl, env)) return undefined
    return stored.value
  }
  const send = async (
    method: string,
    path: string,
    body: RequestInit["body"],
    type?: string,
    timeoutMs = requestTimeoutMs
  ) => {
    const cloud = await identity()
    if (cloud === undefined)
      throw new CloudSandboxError(503, "Connect this machine to Codevisor Cloud first")
    const origin = cloud.serverUrl.replace(/\/+$/, "")
    const request = apiFetch(base, origin, () =>
      readCloudEndpoints(join(options.dataDir, "cloud-endpoints.json"), origin)
    )
    const response = await request(`${origin}${path}`, {
      method,
      headers: {
        "x-api-key": cloud.apiKey,
        ...(type === undefined ? {} : { "content-type": type })
      },
      ...(body === undefined ? {} : { body }),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs)
    }).catch(connectionFailure)
    if (!response.ok) throw await failureOf(response)
    return response
  }
  const exchange = async (method: string, path: string, body?: unknown) => {
    const response = await send(
      method,
      path,
      body === undefined ? undefined : JSON.stringify(body),
      body === undefined ? undefined : "application/json"
    )
    const text = await response.text().catch(connectionFailure)
    return {
      status: response.status,
      body: text === "" ? undefined : (JSON.parse(text) as unknown)
    }
  }
  return {
    identity,
    request: async (method, path, body) => (await exchange(method, path, body)).body,
    exchange,
    putText: async (path, text) => {
      await send("PUT", path, text, "text/plain", uploadTimeoutMs)
    },
    getBytes: async (path) => {
      const response = await send("GET", path, undefined, undefined, uploadTimeoutMs)
      return new Uint8Array(await response.arrayBuffer().catch(connectionFailure))
    },
    putBytes: async (path, bytes) => {
      const body = new Blob([Uint8Array.from(bytes)])
      await send("PUT", path, body, "application/octet-stream", uploadTimeoutMs)
    }
  }
}

const connectionFailure = (cause: unknown): never => {
  if (cause instanceof Error && cause.name === "TimeoutError")
    throw new CloudSandboxError(
      504,
      "Codevisor Cloud took too long to answer. Try again in a moment.",
      CLOUD_TIMED_OUT,
      undefined,
      { cause }
    )
  if (isDroppedConnection(cause))
    throw new CloudSandboxError(
      503,
      "Couldn't reach Codevisor Cloud. Check this machine's network connection and try again.",
      CLOUD_UNREACHABLE,
      undefined,
      { cause }
    )
  throw cause
}

const isDroppedConnection = (cause: unknown): boolean =>
  cause instanceof TypeError && ["fetch failed", "terminated"].includes(cause.message)

const failureOf = async (response: Response): Promise<CloudSandboxError> => {
  const body: unknown = await response.json().catch(() => undefined)
  const error = typeof body === "object" && body !== null ? Reflect.get(body, "error") : undefined
  const code = typeof body === "object" && body !== null ? Reflect.get(body, "code") : undefined
  const details =
    typeof body === "object" && body !== null ? Reflect.get(body, "details") : undefined
  return new CloudSandboxError(
    response.status,
    typeof error === "string" ? error : `Codevisor Cloud answered ${response.status}`,
    typeof code === "string" ? code : undefined,
    isRecord(details) ? details : undefined
  )
}
