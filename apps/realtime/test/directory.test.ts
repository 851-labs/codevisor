import { SELF } from "cloudflare:test"
import { describe, expect, it } from "vitest"
import { z } from "zod"

import { routeKeyOf } from "../src/webhook-relay.js"
import { BASE, connectMachine, internal } from "./realtime-test-support.js"

const endpointId = (fill: string): string => fill.repeat(64)

const authorize = async (endpoint: string): Promise<string> => {
  const response = await SELF.fetch(`${BASE}/api/relay/authorize`, {
    method: "POST",
    headers: { authorization: "Bearer relay-secret", "x-iroh-nodeid": endpoint }
  })
  return response.text()
}

const InboxBody = z.object({ id: z.string(), url: z.string() })

const provision = async (userId: string, accountId = "workspace") => {
  const response = await internal(userId, "/inboxes", {
    method: "POST",
    body: { plugin: "alerts", accountId, ingress: "hook" }
  })
  expect(response.status).toBe(200)
  return InboxBody.parse(await response.json())
}

const deliver = (url: string): Promise<Response> =>
  SELF.fetch(url, { method: "POST", body: JSON.stringify({ hello: "world" }) })

describe("realtime directory", () => {
  it("routes public inbox URLs to their account until the inbox is deleted", async () => {
    const userId = crypto.randomUUID()
    const inbox = await provision(userId)
    expect(await provision(userId)).toEqual(inbox)

    expect((await deliver(inbox.url)).status).toBe(202)
    expect((await deliver(`${BASE}/hooks/i/unknown-inbox`)).status).toBe(404)

    const deleted = await internal(userId, `/inboxes/${inbox.id}`, { method: "DELETE" })
    expect(deleted.status).toBe(200)
    expect((await deliver(inbox.url)).status).toBe(404)
  })

  it("authorizes relay access for a connected endpoint and releases it when the machine goes", async () => {
    const userId = crypto.randomUUID()
    const deviceId = crypto.randomUUID()
    await connectMachine(userId, deviceId, { "x-codevisor-tunnel-endpoint": endpointId("a") })
    expect(await authorize(endpointId("a"))).toBe("true")

    await connectMachine(userId, deviceId, { "x-codevisor-tunnel-endpoint": endpointId("b") })
    expect(await authorize(endpointId("a"))).toBe("false")
    expect(await authorize(endpointId("b"))).toBe("true")

    await internal(userId, `/machines/${deviceId}`, { method: "DELETE" })
    expect(await authorize(endpointId("b"))).toBe("false")
  })

  it("keeps an endpoint that moved to another account when the old account forgets it", async () => {
    const [first, second] = [crypto.randomUUID(), crypto.randomUUID()]
    const deviceId = crypto.randomUUID()
    await connectMachine(first, deviceId, { "x-codevisor-tunnel-endpoint": endpointId("c") })
    await connectMachine(second, crypto.randomUUID(), {
      "x-codevisor-tunnel-endpoint": endpointId("c")
    })

    await internal(first, `/machines/${deviceId}`, { method: "DELETE" })
    expect(await authorize(endpointId("c"))).toBe("true")
  })

  it("imports legacy inboxes, routes and endpoints once without overwriting newer state", async () => {
    const userId = crypto.randomUUID()
    const routeKey = await routeKeyOf("org-1")
    const legacy = {
      inboxes: [
        {
          id: `legacy-${userId}`,
          plugin: "linear",
          accountId: "org-1",
          ingress: "issues",
          createdAt: 1,
          routes: { linear: [routeKey] }
        }
      ],
      tunnelEndpoints: [{ endpointId: endpointId("d"), deviceId: "legacy-device", kind: "machine" }]
    }

    for (const attempt of [1, 2]) {
      const imported = await internal(userId, "/import", { method: "POST", body: legacy })
      expect(imported.status, `attempt ${attempt}`).toBe(200)
    }
    expect(await authorize(endpointId("d"))).toBe("true")
    const found = await internal(userId, "/inboxes?plugin=linear&accountId=org-1&ingress=issues")
    expect(await found.json()).toEqual({ id: `legacy-${userId}` })
    expect((await deliver(`${BASE}/hooks/i/legacy-${userId}`)).status).toBe(202)

    const replacement = { ...legacy.inboxes[0]!, id: `replacement-${userId}` }
    await internal(userId, "/import", {
      method: "POST",
      body: { inboxes: [replacement], tunnelEndpoints: [] }
    })
    const kept = await internal(userId, "/inboxes?plugin=linear&accountId=org-1&ingress=issues")
    expect(await kept.json()).toEqual({ id: `legacy-${userId}` })
    expect((await deliver(`${BASE}/hooks/i/replacement-${userId}`)).status).toBe(404)
  })
})
