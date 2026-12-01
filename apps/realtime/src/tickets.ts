import {
  CONNECT_TICKET_HEADER,
  CONNECT_TICKET_PATH,
  CONNECT_TICKET_QUERY,
  DEV_REALTIME_PUBLIC_KEYS,
  realtimeVerifier,
  type ConnectTicket,
  type RealtimeVerifier
} from "@codevisor/cloud-realtime"
import { z } from "zod"

import { isDevAuthEnabled, type RealtimeBindings } from "./env.js"

export type TicketOutcome = { readonly ticket: ConnectTicket } | { readonly refused: Response }

export const verifierFor = (env: RealtimeBindings): RealtimeVerifier => {
  const keys = publicKeys(env)
  const cached = verifiers.get(keys)
  if (cached !== undefined) return cached

  const verifier = realtimeVerifier(keys)
  verifiers.set(keys, verifier)
  return verifier
}

export const connectTicket = async (
  env: RealtimeBindings,
  request: Request
): Promise<TicketOutcome> => {
  const presented = presentedTicket(request) ?? (await exchangeLegacyCredential(env, request))
  if (presented instanceof Response) return { refused: presented }

  const ticket = await verifierFor(env).verifyConnectTicket(presented)
  if (ticket === undefined)
    return { refused: Response.json({ error: "unauthorized" }, { status: 401 }) }
  return { ticket }
}

const verifiers = new Map<string, RealtimeVerifier>()

const publicKeys = (env: RealtimeBindings): string => {
  if (env.REALTIME_PUBLIC_KEYS) return env.REALTIME_PUBLIC_KEYS
  if (isDevAuthEnabled(env)) return DEV_REALTIME_PUBLIC_KEYS
  throw new Error("REALTIME_PUBLIC_KEYS is required when DEV_AUTH is not enabled")
}

const presentedTicket = (request: Request): string | undefined =>
  request.headers.get(CONNECT_TICKET_HEADER) ??
  new URL(request.url).searchParams.get(CONNECT_TICKET_QUERY) ??
  undefined

const exchangeLegacyCredential = async (
  env: RealtimeBindings,
  request: Request
): Promise<string | Response> => {
  const response = await cloudFetch(env, legacyExchange(request))
  if (!response.ok) return passThrough(response)

  const body = TicketBody.safeParse(await response.json().catch(() => undefined))
  if (!body.success) return Response.json({ error: "unauthorized" }, { status: 401 })
  return body.data.ticket
}

const legacyExchange = (request: Request): Request => {
  const url = new URL(request.url)
  const headers = new Headers()
  const apiKey = request.headers.get("x-api-key") ?? url.searchParams.get("apiKey")
  const token = url.searchParams.get("token")
  const authorization = token === null ? request.headers.get("authorization") : `Bearer ${token}`
  if (apiKey !== null) headers.set("x-api-key", apiKey)
  if (authorization !== null) headers.set("authorization", authorization)
  copyHeader(request, headers, "cf-connecting-ip")
  copyHeader(request, headers, "user-agent")
  return new Request(new URL(CONNECT_TICKET_PATH, url.origin), { method: "POST", headers })
}

const cloudFetch = (env: RealtimeBindings, request: Request): Promise<Response> => {
  if (env.CLOUD !== undefined) return env.CLOUD.fetch(request)
  if (!env.CLOUD_URL) throw new Error("CLOUD_URL is required to exchange legacy credentials")

  const url = new URL(request.url)
  return fetch(new Request(`${env.CLOUD_URL}${url.pathname}`, request))
}

const passThrough = async (response: Response): Promise<Response> =>
  new Response(await response.arrayBuffer(), {
    status: response.status,
    headers: { "content-type": response.headers.get("content-type") ?? "application/json" }
  })

const copyHeader = (from: Request, to: Headers, name: string): void => {
  const value = from.headers.get(name)
  if (value !== null) to.set(name, value)
}

const TicketBody = z.object({ ticket: z.string().min(1) })
