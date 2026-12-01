import { inbox, inboxRoute, sentryInstallation, tunnelEndpoint } from "@codevisor/cloud-db/schema"
import { DEV_REALTIME_PUBLIC_KEYS, realtimeVerifier } from "@codevisor/cloud-realtime"
import { SELF } from "cloudflare:test"
import { describe, expect, it } from "vitest"
import { z } from "zod"

import { importLegacyDirectory } from "../src/realtime-import.js"
import { authed, BASE, connectApp, devLogin } from "./cloud-test-support.js"
import { testDb, testEnv } from "./database-test-support.js"
import {
  createInbox,
  InboxBody,
  machineIdentity,
  postWebhook,
  signUpUser
} from "./inbox-test-support.js"
import { readJson, SessionUserBody } from "./json-test-support.js"

const TicketBody = z.object({ ticket: z.string(), expiresAt: z.string() })

const verifier = realtimeVerifier(DEV_REALTIME_PUBLIC_KEYS)

const issueTicket = (headers: Record<string, string>): Promise<Response> =>
  SELF.fetch(`${BASE}/api/realtime/tickets`, { method: "POST", headers })

const userIdOf = async (token: string): Promise<string> => {
  const session = await SELF.fetch(`${BASE}/api/auth/get-session`, { headers: authed(token) })
  return (await readJson(session, SessionUserBody))!.user.id
}

const relayAuthorized = async (endpoint: string): Promise<string> => {
  const response = await SELF.fetch(`${BASE}/api/relay/authorize`, {
    method: "POST",
    headers: { authorization: "Bearer relay-secret", "x-iroh-nodeid": endpoint }
  })
  return response.text()
}

describe("realtime tickets", () => {
  it("issues machine and app tickets that realtime verifies, and refuses bad credentials", async () => {
    const token = await signUpUser()
    const machine = await machineIdentity(token)

    const machineTicket = await readJson(
      await issueTicket({ "x-api-key": machine.apiKey }),
      TicketBody
    )
    const appTicket = await readJson(await issueTicket(authed(token)), TicketBody)

    expect(await verifier.verifyConnectTicket(machineTicket.ticket)).toMatchObject({
      userId: await userIdOf(token),
      kind: "machine",
      deviceId: machine.deviceId
    })
    expect(await verifier.verifyConnectTicket(appTicket.ticket)).toMatchObject({
      kind: "app",
      sessionId: expect.any(String)
    })
    expect((await issueTicket({ "x-api-key": "nope" })).status).toBe(401)
    expect((await issueTicket({})).status).toBe(401)
  })

  it("drops an app that connected with its session the moment it signs out", async () => {
    const token = await devLogin()
    const app = await connectApp(token)
    const closed = new Promise<number>((resolve) =>
      app.socket.addEventListener("close", (event) => resolve(event.code))
    )

    const signedOut = await SELF.fetch(`${BASE}/api/auth/sign-out`, {
      method: "POST",
      headers: { ...authed(token), origin: BASE }
    })

    expect(signedOut.status).toBe(200)
    expect(await closed).toBe(4201)
  })
})

describe("legacy Postgres inboxes", () => {
  it("keeps an inbox provisioned before the split at the same URL", async () => {
    const token = await signUpUser()
    const userId = await userIdOf(token)
    const machine = await machineIdentity(token)
    const legacyId = `legacy-${crypto.randomUUID()}`
    await testDb().insert(inbox).values({
      id: legacyId,
      userId,
      plugin: "alerts",
      accountId: "a",
      ingress: "hook",
      createdAt: 0
    })

    const provisioned = await createInbox(machine.apiKey, {
      plugin: "alerts",
      accountId: "a",
      ingress: "hook"
    })

    expect(provisioned.status).toBe(200)
    expect((await readJson(provisioned, InboxBody)).id).toBe(legacyId)
    expect((await postWebhook(`${BASE}/hooks/i/${legacyId}`, "{}")).status).toBe(202)
  })

  it("copies every account's inboxes, routes, endpoints and Sentry installs into realtime", async () => {
    const userId = await userIdOf(await signUpUser())
    const legacyId = `import-${crypto.randomUUID()}`
    const endpoint = "e".repeat(63) + Math.floor(Math.random() * 10).toString()
    const db = testDb()
    await db.insert(inbox).values({
      id: legacyId,
      userId,
      plugin: "linear",
      accountId: "org",
      ingress: "issues",
      createdAt: 0
    })
    await db
      .insert(inboxRoute)
      .values({ inboxId: legacyId, route: "linear", routeKey: "a".repeat(64), createdAt: 0 })
    await db.insert(tunnelEndpoint).values({
      endpointId: endpoint,
      userId,
      deviceId: "legacy-machine",
      kind: "machine",
      updatedAt: 0
    })
    await db
      .insert(sentryInstallation)
      .values({ uuid: crypto.randomUUID(), organizationId: "1", createdAt: 0 })

    const imported = await importLegacyDirectory(db, testEnv().realtime)

    expect(imported.inboxes).toBeGreaterThanOrEqual(1)
    expect(imported.sentryInstallations).toBeGreaterThanOrEqual(1)
    expect((await postWebhook(`${BASE}/hooks/i/${legacyId}`, "{}")).status).toBe(202)
    expect(await relayAuthorized(endpoint)).toBe("true")
  })
})
