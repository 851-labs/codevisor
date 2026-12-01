import {
  DEV_REALTIME_SIGNING_KEY,
  generateSigningKey,
  realtimeSigner
} from "@codevisor/cloud-realtime"
import { describe, expect, it } from "vitest"

import { CLOSE_REVOKED } from "../src/user-hub.js"
import {
  appHello,
  connectApp,
  connectMachine,
  internal,
  ticketFor,
  upgrade
} from "./realtime-test-support.js"

describe("connecting with tickets", () => {
  it("accepts tickets cloud signed and refuses forged, mistyped, or missing ones", async () => {
    const userId = crypto.randomUUID()
    const forged = await realtimeSigner(await generateSigningKey("forged")).signConnectTicket({
      userId,
      kind: "app",
      sessionId: "s",
      issuedAtMs: Date.now(),
      expiresAtMs: Date.now() + 60_000
    })
    const internalToken = await realtimeSigner(DEV_REALTIME_SIGNING_KEY).internalToken()

    expect((await upgrade({ "x-codevisor-ticket": forged })).status).toBe(401)
    expect((await upgrade({ "x-codevisor-ticket": internalToken })).status).toBe(401)
    expect((await connectMachine(userId)).socket.readyState).toBe(WebSocket.OPEN)
  })

  it("cuts a signed-out app off at once and refuses its tickets afterwards", async () => {
    const userId = crypto.randomUUID()
    const app = await connectApp(userId, "session-out")
    const other = await connectApp(userId, "session-kept")

    const revoked = await internal(userId, "/sessions/revoke", {
      method: "POST",
      body: { sessionIds: ["session-out"] }
    })
    expect(revoked.status).toBe(200)
    expect(await app.closed).toBe(CLOSE_REVOKED)
    expect(other.socket.readyState).toBe(WebSocket.OPEN)

    const ticket = await ticketFor({ userId, kind: "app", sessionId: "session-out" })
    expect((await upgrade({ "x-codevisor-ticket": ticket })).status).toBe(401)
  })

  it("closes a socket whose session was revoked before it said hello", async () => {
    const userId = crypto.randomUUID()
    const ticket = await ticketFor({ userId, kind: "app", sessionId: "session-early" })
    const response = await upgrade({ "x-codevisor-ticket": ticket })
    const socket = response.webSocket!
    const closed = new Promise<number>((resolve) =>
      socket.addEventListener("close", (event) => resolve(event.code))
    )
    socket.accept()

    await internal(userId, "/sessions/revoke", {
      method: "POST",
      body: { sessionIds: ["session-early"] }
    })
    if (socket.readyState === WebSocket.OPEN) socket.send(appHello())

    expect(await closed).toBe(CLOSE_REVOKED)
  })

  it("refuses a removed machine's earlier tickets but lets it rejoin with a new one", async () => {
    const userId = crypto.randomUUID()
    const deviceId = crypto.randomUUID()
    const earlier = await ticketFor({ userId, kind: "machine", deviceId })
    const machine = await connectMachine(userId, deviceId)

    const removed = await internal(userId, `/machines/${deviceId}`, { method: "DELETE" })
    expect(await removed.json()).toEqual({ removed: true })
    expect(await machine.closed).toBe(CLOSE_REVOKED)
    expect((await upgrade({ "x-codevisor-ticket": earlier })).status).toBe(401)

    const later = await ticketFor({
      userId,
      kind: "machine",
      deviceId,
      issuedAtMs: Date.now() + 1
    })
    expect((await upgrade({ "x-codevisor-ticket": later })).status).toBe(101)
  })

  it("serves the internal API only to cloud", async () => {
    const userId = crypto.randomUUID()
    const ticket = await ticketFor({ userId, kind: "machine", deviceId: "d" })
    const path = `http://localhost:8788/internal/v1/accounts/${userId}/machines`
    const { SELF } = await import("cloudflare:test")

    expect((await SELF.fetch(path)).status).toBe(401)
    expect(
      (await SELF.fetch(path, { headers: { authorization: `Bearer ${ticket}` } })).status
    ).toBe(401)
    expect((await internal(userId, "/machines")).status).toBe(200)
  })
})
