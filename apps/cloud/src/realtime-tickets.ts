import {
  CONNECT_TICKET_LIFETIME_MS,
  CONNECT_TICKET_PATH,
  type ConnectTicket,
  type ConnectTicketResponse
} from "@codevisor/cloud-realtime"
import { Hono, type Context } from "hono"

import { createAuth } from "./auth.js"
import type { CloudEnv } from "./env.js"
import { verifyMachineKey } from "./machine-keys.js"

export const realtimeTickets = new Hono<{ Bindings: CloudEnv }>()

realtimeTickets.post(CONNECT_TICKET_PATH, async (c) => {
  c.header("Cache-Control", "no-store")
  const machineKey = c.req.header("x-api-key")
  if (machineKey !== undefined) return machineTicket(c, machineKey)

  return appTicket(c)
})

type TicketContext = Context<{ Bindings: CloudEnv }>

const machineTicket = async (c: TicketContext, key: string): Promise<Response> => {
  const machine = await verifyMachineKey(c.env, key)
  if (machine === undefined) return c.json({ error: "invalid machine credential" }, 401)

  const now = Date.now()
  return issued(c, {
    userId: machine.userId,
    kind: "machine",
    deviceId: machine.deviceId,
    issuedAtMs: now,
    expiresAtMs: ticketExpiry(now, machine.expiresAtMs)
  })
}

const appTicket = async (c: TicketContext): Promise<Response> => {
  const session = await createAuth(c.env).api.getSession({ headers: c.req.raw.headers })
  if (session === null) return c.json({ error: "unauthorized" }, 401)

  const now = Date.now()
  return issued(c, {
    userId: session.user.id,
    kind: "app",
    sessionId: session.session.id,
    issuedAtMs: now,
    expiresAtMs: ticketExpiry(now, session.session.expiresAt.getTime())
  })
}

const issued = async (c: TicketContext, ticket: ConnectTicket): Promise<Response> => {
  const body: ConnectTicketResponse = {
    ticket: await c.env.realtimeSigner.signConnectTicket(ticket),
    expiresAt: new Date(ticket.expiresAtMs).toISOString()
  }
  return c.json(body)
}

const ticketExpiry = (now: number, credentialExpiresAtMs: number | undefined): number =>
  Math.min(now + CONNECT_TICKET_LIFETIME_MS, credentialExpiresAtMs ?? Number.POSITIVE_INFINITY)
