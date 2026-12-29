import type { Context } from "hono"

import { CloudBreaker } from "./cloud-breaker.js"
import type { RealtimeBindings } from "./env.js"

export interface ClientPlace {
  readonly country?: unknown
  readonly continent?: unknown
  readonly latitude?: unknown
  readonly longitude?: unknown
}

export type ForwardOutcome = "ok" | "timeout" | "error" | "breaker"

export interface ForwardLog {
  readonly event: "cloud_forward"
  readonly method: string
  readonly status: number
  readonly ms: number
  readonly outcome: ForwardOutcome
  readonly attempts: number
}

export interface ForwardDependencies {
  readonly place: ClientPlace
  readonly fetch: (request: Request, signal: AbortSignal) => Promise<Response>
  readonly now: () => number
  readonly log: (entry: ForwardLog) => void
  readonly breaker: CloudBreaker
  readonly timeoutMs: (path: string) => number
}

export const RETRY_AFTER_SECONDS = 5

export const headerTimeoutMs = (path: string): number => {
  if (path.startsWith("/api/machine/ios-releases/")) return 65_000
  if (path.startsWith("/api/auth/")) return 15_000
  if (/^\/api\/sandboxes\/[^/]+\/wait$/.test(path)) return 55_000
  return 3_000
}

const isolateBreaker = new CloudBreaker()

export const forwardUnmatchedToCloud = (
  c: Context<{ Bindings: RealtimeBindings }>
): Promise<Response> =>
  forwardToCloud(c.req.raw, c.env, {
    place: clientPlace(c.req.raw),
    fetch: (request, signal) => fetch(request, { signal }),
    now: () => Date.now(),
    log: (entry) => console.log(JSON.stringify(entry)),
    breaker: isolateBreaker,
    timeoutMs: headerTimeoutMs
  })

export const forwardToCloud = async (
  incoming: Request,
  env: Pick<RealtimeBindings, "FORWARD_UNMATCHED_TO" | "FORWARD_SECRET">,
  dependencies: ForwardDependencies
): Promise<Response> => {
  const origin = env.FORWARD_UNMATCHED_TO ?? ""
  if (origin === "") return new Response("404 Not Found", { status: 404 })

  const started = dependencies.now()
  const idempotent = incoming.method === "GET" || incoming.method === "HEAD"
  const finish = (status: number, outcome: ForwardOutcome, attempts: number) =>
    dependencies.log({
      event: "cloud_forward",
      method: incoming.method,
      status,
      ms: dependencies.now() - started,
      outcome,
      attempts
    })

  if (!dependencies.breaker.admits(started)) {
    finish(503, "breaker", 0)
    return unavailable(incoming, true)
  }
  const attempt = () =>
    attemptForward(
      forwardedRequest(incoming, origin, env.FORWARD_SECRET, dependencies.place),
      dependencies.fetch,
      dependencies.timeoutMs(new URL(incoming.url).pathname)
    )
  let result = await attempt()
  let attempts = 1
  if (result.failure === "error" && idempotent) {
    result = await attempt()
    attempts = 2
  }
  if (result.response === undefined) {
    dependencies.breaker.failed(dependencies.now())
    finish(503, result.failure, attempts)
    return unavailable(incoming, idempotent)
  }
  dependencies.breaker.succeeded()
  finish(result.response.status, "ok", attempts)
  const response = new Response(result.response.body, result.response)
  response.headers.append("server-timing", `cloud-forward;dur=${dependencies.now() - started}`)
  return response
}

type Attempt =
  | { readonly response: Response; readonly failure?: undefined }
  | { readonly response?: undefined; readonly failure: "timeout" | "error" }

const attemptForward = async (
  request: Request,
  send: ForwardDependencies["fetch"],
  timeoutMs: number
): Promise<Attempt> => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return { response: await send(request, controller.signal) }
  } catch {
    return { failure: controller.signal.aborted ? "timeout" : "error" }
  } finally {
    clearTimeout(timer)
  }
}

const unavailableMessage = "Codevisor Cloud is temporarily unavailable. Try again in a moment."

const unavailable = (incoming: Request, retryable: boolean): Response => {
  const headers = { "retry-after": String(RETRY_AFTER_SECONDS), "cache-control": "no-store" }
  const wantsPage =
    incoming.method === "GET" && (incoming.headers.get("accept") ?? "").includes("text/html")
  if (wantsPage) {
    return new Response(unavailablePage, {
      status: 503,
      headers: { ...headers, "content-type": "text/html; charset=utf-8" }
    })
  }
  return Response.json(
    { error: unavailableMessage, code: "cloud_unavailable", retryable },
    { status: 503, headers }
  )
}

const unavailablePage = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<meta http-equiv="refresh" content="${RETRY_AFTER_SECONDS}"><title>Codevisor Cloud</title></head>
<body style="font-family: system-ui, sans-serif; max-width: 32rem; margin: 4rem auto; padding: 0 1rem">
<h1 style="font-size: 1.25rem">Codevisor Cloud is temporarily unavailable</h1>
<p>This page will try again in a few seconds.</p>
</body></html>`

export const forwardedRequest = (
  incoming: Request,
  origin: string,
  secret: string | undefined,
  place: ClientPlace
): Request => {
  const url = new URL(incoming.url)
  const headers = new Headers()
  for (const [name, value] of incoming.headers) {
    if (!droppedHeader(name)) headers.set(name, value)
  }
  headers.set("x-forwarded-host", url.host)
  headers.set("x-forwarded-proto", url.protocol.replace(":", ""))
  if (secret !== undefined && secret !== "") {
    headers.set("x-codevisor-forward", secret)
    const client = incoming.headers.get("cf-connecting-ip")
    if (client !== null) headers.set("x-codevisor-client-ip", client)
    for (const [name, value] of Object.entries(place)) {
      if (typeof value === "string" || typeof value === "number") {
        headers.set(`x-codevisor-client-${name}`, String(value))
      }
    }
  }
  const hasBody = incoming.method !== "GET" && incoming.method !== "HEAD"
  return new Request(`${origin}${url.pathname}${url.search}`, {
    method: incoming.method,
    headers,
    redirect: "manual",
    ...(hasBody ? { body: incoming.body, duplex: "half" } : {})
  } satisfies RequestInit & { readonly duplex?: "half" })
}

const droppedHeader = (name: string): boolean =>
  name === "host" ||
  name.startsWith("cf-") ||
  name.startsWith("x-codevisor-") ||
  name === "x-forwarded-host" ||
  name === "x-forwarded-proto" ||
  name === "true-client-ip"

const clientPlace = (request: Request): ClientPlace => {
  const cf: unknown = Reflect.get(request, "cf")
  const read = (name: string): unknown =>
    cf === undefined ? undefined : Reflect.get(Object(cf), name)
  return {
    country: read("country"),
    continent: read("continent"),
    latitude: read("latitude"),
    longitude: read("longitude")
  }
}
