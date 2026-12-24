import { describe, expect, it } from "vitest"

import { RealtimeClient, RealtimeError } from "./client.js"
import { accountPath, isMachineIcon, LOCATION_HINT_HEADER } from "./contract.js"

interface Exchange {
  readonly request: Request
  readonly body: string
}

const recordingClient = (reply: (request: Request) => Response) => {
  const exchanges: Exchange[] = []
  const client = new RealtimeClient({
    baseUrl: "https://realtime.test",
    token: async () => "internal-token",
    transport: async (request) => {
      exchanges.push({ request, body: await request.clone().text() })
      return reply(request)
    }
  })
  return { client, exchanges }
}

const machine = {
  deviceId: "d1",
  name: "Desk",
  publicKey: "k".repeat(43),
  online: true,
  lastSeenAt: "2100-01-01T00:00:00.000Z"
}

const replies: Record<string, unknown> = {
  "GET /machines": { machines: [machine] },
  "PATCH /machines/d%201": { updated: true },
  "DELETE /machines/d1": { removed: false },
  "POST /machines/d1/oauth-callbacks": { outcome: "offline", machineName: "Desk" }
}

const answer = (request: Request): Response => {
  const path = new URL(request.url).pathname.replace(accountPath("u/1"), "")
  return Response.json(replies[`${request.method} ${path}`] ?? { ok: true })
}

describe("RealtimeClient", () => {
  it("signs every call, scopes it to the account, and carries the location hint", async () => {
    const { client, exchanges } = recordingClient(answer)
    const account = client.account("u/1", "weur")

    expect(await account.listMachines()).toEqual([machine])
    expect(await account.updateMachine("d 1", { name: "New" })).toBe(true)
    expect(await account.removeMachine("d1")).toBe(false)
    expect(await account.deliverOAuthCallback("d1", { state: "s" })).toEqual({
      outcome: "offline",
      machineName: "Desk"
    })
    await account.recordMachineOrigin("d1", {
      addedBy: { deviceId: "d0", name: "Laptop" },
      ephemeralProvider: null
    })
    await account.revokeSessions(["s1"])
    await account.revokeSessions([])
    await account.importLegacy({ inboxes: [], tunnelEndpoints: [] })
    await account.deleteAccount()

    expect(exchanges).toHaveLength(8)
    for (const { request } of exchanges) {
      expect(request.headers.get("authorization")).toBe("Bearer internal-token")
      expect(request.headers.get(LOCATION_HINT_HEADER)).toBe("weur")
      expect(new URL(request.url).pathname.startsWith("/internal/v1/accounts/u%2F1")).toBe(true)
    }
    expect(JSON.parse(exchanges[1]!.body)).toEqual({ name: "New" })
  })

  it("requests only connected presence for runner recovery", async () => {
    const { client, exchanges } = recordingClient(answer)
    const account = client.account("u/1")
    await account.listMachines()
    await account.listMachines("connected")
    expect(exchanges.map(({ request }) => new URL(request.url).search)).toEqual([
      "",
      "?connected=1"
    ])
  })

  it("forwards requests as they are and throws on failed typed calls", async () => {
    const { client, exchanges } = recordingClient(() => new Response("nope", { status: 503 }))
    const account = client.account("u1")

    const forwarded = await account.forward("/inboxes", { method: "GET", query: "?plugin=a" })
    expect(forwarded.status).toBe(503)
    expect(exchanges[0]!.request.url).toBe(
      "https://realtime.test/internal/v1/accounts/u1/inboxes?plugin=a"
    )
    expect(exchanges[0]!.request.headers.has(LOCATION_HINT_HEADER)).toBe(false)
    await expect(account.listMachines()).rejects.toBeInstanceOf(RealtimeError)
    await expect(client.importSentryInstallations([])).rejects.toBeInstanceOf(RealtimeError)
  })

  it("imports Sentry installations outside any account", async () => {
    const { client, exchanges } = recordingClient(() => Response.json({ ok: true }))

    await client.importSentryInstallations([{ uuid: "i", organizationId: "o" }])

    expect(new URL(exchanges[0]!.request.url).pathname).toBe(
      "/internal/v1/sentry-installations/import"
    )
  })
})

describe("machine icons", () => {
  it("accepts dotted lowercase symbol names only", () => {
    expect(isMachineIcon("laptopcomputer")).toBe(true)
    expect(isMachineIcon("server.rack")).toBe(true)
    expect(isMachineIcon("Server")).toBe(false)
    expect(isMachineIcon("a".repeat(65))).toBe(false)
    expect(isMachineIcon(3)).toBe(false)
  })
})
