import { readFile, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

export type EndpointKind = "api" | "realtime"

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export const ENDPOINT_DOWN_MS = 5 * 60_000

interface Stored {
  readonly serverUrl: string
  readonly api: string
  readonly realtime: string
}

const webOrigin = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined
  try {
    const url = new URL(value)
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : undefined
  } catch {
    return undefined
  }
}

const advertisedIn = (value: unknown): { api: string; realtime: string } | undefined => {
  const api = webOrigin(Reflect.get(Object(value), "api"))
  const realtime = webOrigin(Reflect.get(Object(value), "realtime"))
  return api === undefined || realtime === undefined ? undefined : { api, realtime }
}

export const cloudEndpointsPath = (credentialsPath: string): string =>
  join(dirname(credentialsPath), "cloud-endpoints.json")

const origin = (url: string): string => url.replace(/\/+$/, "")

export const refreshCloudEndpoints = async (
  fetchImpl: FetchLike,
  serverUrl: string,
  path: string
): Promise<void> => {
  const response = await fetchImpl(`${origin(serverUrl)}/.well-known/codevisor`, {
    signal: AbortSignal.timeout(10_000)
  })
  if (!response.ok) return
  const body: unknown = await response.json()
  const endpoints = advertisedIn(Reflect.get(Object(body), "endpoints"))
  if (endpoints === undefined) {
    await rm(path, { force: true })
    return
  }
  const stored: Stored = { serverUrl: origin(serverUrl), ...endpoints }
  await writeFile(path, JSON.stringify(stored, null, 2))
}

export const readCloudEndpoints = async (
  path: string,
  serverUrl: string
): Promise<Stored | undefined> => {
  const text = await readFile(path, "utf8").catch(() => undefined)
  if (text === undefined) return undefined
  const parsed: unknown = JSON.parse(text)
  const endpoints = advertisedIn(parsed)
  const storedServer: unknown = Reflect.get(Object(parsed), "serverUrl")
  return endpoints !== undefined && storedServer === origin(serverUrl)
    ? { serverUrl: storedServer, ...endpoints }
    : undefined
}

const downUntil = new Map<string, number>()

const healthy = (url: string, now: number): boolean => (downUntil.get(url) ?? 0) <= now

export const cloudEndpointUrl = (
  stored: Stored | undefined,
  serverUrl: string,
  kind: EndpointKind,
  now = Date.now()
): string => {
  const advertised = stored === undefined ? undefined : origin(stored[kind])
  return advertised !== undefined && healthy(advertised, now) ? advertised : origin(serverUrl)
}

export const markCloudEndpointDown = (url: string, now = Date.now()): void => {
  downUntil.set(origin(url), now + ENDPOINT_DOWN_MS)
}

export const resetCloudEndpointHealth = (): void => downUntil.clear()

export const apiFetch =
  (base: FetchLike, serverUrl: string, endpoints: () => Promise<Stored | undefined>): FetchLike =>
  async (input, init) => {
    const server = origin(serverUrl)
    if (!input.startsWith(`${server}/`) || input.startsWith(`${server}/.well-known/`)) {
      return base(input, init)
    }
    const api = cloudEndpointUrl(await endpoints(), serverUrl, "api")
    if (api === server) return base(input, init)
    const attempt = AbortSignal.timeout(ADVERTISED_ATTEMPT_MS)
    const signal = init?.signal ? AbortSignal.any([init.signal, attempt]) : attempt
    try {
      return await base(`${api}${input.slice(server.length)}`, { ...init, signal })
    } catch (cause) {
      if (init?.signal?.aborted === true) throw cause
      markCloudEndpointDown(api)
      return base(input, init)
    }
  }

export const ADVERTISED_ATTEMPT_MS = 10_000

export const ENDPOINT_REFRESH_MS = 10 * 60_000

export const watchCloudEndpoints = async (
  fetchImpl: FetchLike,
  serverUrl: string,
  credentialsPath: string,
  log: (line: string) => void
) => {
  const path = cloudEndpointsPath(credentialsPath)
  let stored = await readCloudEndpoints(path, serverUrl)
  const refresh = async () => {
    await refreshCloudEndpoints(fetchImpl, serverUrl, path).catch(() => undefined)
    stored = await readCloudEndpoints(path, serverUrl)
  }
  await refresh()
  const timer = setInterval(() => void refresh(), ENDPOINT_REFRESH_MS)
  timer.unref()
  return {
    url: (kind: EndpointKind) => cloudEndpointUrl(stored, serverUrl, kind),
    unreachable: (url: string) => {
      if (origin(url) === origin(serverUrl)) return
      markCloudEndpointDown(url)
      log(`Cloud: ${url} is unreachable; using ${serverUrl} for a while`)
    },
    stop: () => clearInterval(timer)
  }
}

export const endpointAwareFetch =
  (
    base: FetchLike,
    credentialsPath: string,
    serverUrl: () => Promise<string | undefined>
  ): FetchLike =>
  async (input, init) => {
    const server = await serverUrl()
    if (server === undefined) return base(input, init)
    const path = cloudEndpointsPath(credentialsPath)
    return apiFetch(base, server, () => readCloudEndpoints(path, server))(input, init)
  }
