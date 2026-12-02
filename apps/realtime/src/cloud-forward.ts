import type { Context } from "hono"

import type { RealtimeBindings } from "./env.js"

export interface ClientPlace {
  readonly country?: unknown
  readonly continent?: unknown
  readonly latitude?: unknown
  readonly longitude?: unknown
}

export interface ForwardLog {
  readonly event: "cloud_forward"
  readonly method: string
  readonly status: number
  readonly ms: number
}

export const forwardUnmatchedToCloud = (
  c: Context<{ Bindings: RealtimeBindings }>
): Promise<Response> =>
  forwardToCloud(c.req.raw, c.env, {
    place: clientPlace(c.req.raw),
    fetch: (request) => fetch(request),
    now: () => Date.now(),
    log: (entry) => console.log(JSON.stringify(entry))
  })

export interface ForwardDependencies {
  readonly place: ClientPlace
  readonly fetch: (request: Request) => Promise<Response>
  readonly now: () => number
  readonly log: (entry: ForwardLog) => void
}

export const forwardToCloud = async (
  incoming: Request,
  env: Pick<RealtimeBindings, "FORWARD_UNMATCHED_TO" | "FORWARD_SECRET">,
  dependencies: ForwardDependencies
): Promise<Response> => {
  const origin = env.FORWARD_UNMATCHED_TO ?? ""
  if (origin === "") return new Response("404 Not Found", { status: 404 })

  const started = dependencies.now()
  const outcome = await dependencies
    .fetch(forwardedRequest(incoming, origin, env.FORWARD_SECRET, dependencies.place))
    .catch(() => undefined)
  const ms = dependencies.now() - started
  dependencies.log({
    event: "cloud_forward",
    method: incoming.method,
    status: outcome?.status ?? 502,
    ms
  })
  if (outcome === undefined) {
    return Response.json({ error: "cloud unavailable" }, { status: 502 })
  }
  const response = new Response(outcome.body, outcome)
  response.headers.append("server-timing", `cloud-forward;dur=${ms}`)
  return response
}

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
