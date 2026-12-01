import {
  pluginAgeRatings,
  pluginBlocks,
  pluginConsents,
  pluginPublisherBlocks,
  pluginReports
} from "@codevisor/cloud-db/schema"
import {
  createExecutionContext,
  createScheduledController,
  env,
  SELF,
  waitOnExecutionContext
} from "cloudflare:test"
import { eq } from "drizzle-orm"
import type { PgTable } from "drizzle-orm/pg-core"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { z } from "zod"

import { reportsPerHour } from "../src/plugin-moderation.js"
import worker from "../src/worker.js"
import { BASE, devLogin } from "./cloud-test-support.js"
import { testDb } from "./database-test-support.js"
import { parseJson } from "./json-test-support.js"

const report = {
  id: "a0000000-0000-4000-8000-000000000001",
  pluginId: "app.linear/linear",
  pluginName: "Linear",
  reason: "Privacy or security",
  details: "Unexpected data upload"
}
const consent = { pluginId: "app.linear/linear", consentKey: "a".repeat(64), noticeVersion: 1 }
const metadata = {
  name: "Linear",
  version: "1.0.2",
  ageRating: 4,
  publisher: "Linear",
  capabilities: { tools: 12, events: 0, skills: 0, panes: 0, ingress: 0 }
}
const hourMs = 3_600_000

const request = (path: string, token?: string, body?: unknown, method = "POST") =>
  new Request(`${BASE}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {})
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  })

const send = (path: string, token?: string, body?: unknown, method = "POST") =>
  SELF.fetch(request(path, token, body, method))

const reportId = (index: number): string =>
  `a0000000-0000-4000-8000-${String(index).padStart(12, "0")}`

const reportRow = async (id: string) => {
  const [row] = await testDb()
    .select({ plugin_id: pluginReports.pluginId, notified_at: pluginReports.notifiedAt })
    .from(pluginReports)
    .where(eq(pluginReports.id, id))
  return row ?? null
}

const tableCount = (table: PgTable): Promise<number> => testDb().$count(table)

const slackBindings = (fetcher: (url: string, init?: RequestInit) => Promise<Response>) => ({
  ...env,
  PLUGIN_REPORT_SLACK_WEBHOOK: "https://hooks.slack.com/services/test/test/test",
  PLUGIN_REPORT_FETCH: fetcher
})

const userTables = [pluginReports, pluginConsents, pluginPublisherBlocks]
const policyPlugin = "com.example/notes"

beforeEach(async () => {
  for (const table of userTables) await testDb().delete(table)
})

describe("plugin reports", () => {
  it("authenticates reports and validates input", async () => {
    expect((await send("/api/plugins/reports", undefined, report)).status).toBe(401)
    const token = await devLogin()

    for (const body of [
      null,
      [],
      {},
      { ...report, pluginId: "app.linear/linear/extra" },
      { ...report, pluginId: "acme.notes" },
      { ...report, pluginId: `app.linear/${"x".repeat(200)}` },
      { ...report, pluginId: "custom:bad host" },
      { ...report, reason: "Boring" },
      { ...report, details: "x".repeat(2001) }
    ]) {
      expect((await send("/api/plugins/reports", token, body)).status).toBe(400)
    }
  })

  it("persists before notifying, retries failures on the cron, and keeps retries idempotent", async () => {
    const token = await devLogin()
    const sent: unknown[] = []
    const failing = vi.fn((_url: string, init?: RequestInit) => {
      sent.push(parseJson(init?.body, z.unknown()))
      return Promise.resolve(new Response("unavailable", { status: 503 }))
    })
    const ctx = createExecutionContext()

    const created = await worker.fetch(
      request("/api/plugins/reports", token, report),
      slackBindings(failing),
      ctx
    )
    await waitOnExecutionContext(ctx)

    expect(created.status).toBe(201)
    expect(await reportRow(report.id)).toEqual({ plugin_id: report.pluginId, notified_at: null })
    expect(sent).toEqual([
      {
        blocks: [
          {
            type: "section",
            text: {
              type: "plain_text",
              text: [
                "Plugin report: Linear",
                "Plugin: app.linear/linear",
                "Publisher: app.linear",
                "Page: https://www.codevisor.dev/plugins/app.linear%2Flinear",
                "Reason: Privacy or security",
                "Unexpected data upload",
                `Report: ${report.id}`
              ].join("\n")
            }
          }
        ]
      }
    ])

    const cron = createExecutionContext()
    worker.scheduled(
      createScheduledController(),
      slackBindings(async () => new Response("ok")),
      cron
    )
    await waitOnExecutionContext(cron)

    expect(await reportRow(report.id)).toEqual({
      plugin_id: report.pluginId,
      notified_at: Date.now()
    })
    expect((await send("/api/plugins/reports", token, report)).status).toBe(200)
    expect(await tableCount(pluginReports)).toBe(1)
  })

  it("stores reports and posts nothing while no Slack webhook is set", async () => {
    const token = await devLogin()
    const fetcher = vi.fn(async () => new Response("ok"))
    const unconfigured = { ...env, PLUGIN_REPORT_FETCH: fetcher }
    const ctx = createExecutionContext()

    const created = await worker.fetch(
      request("/api/plugins/reports", token, report),
      unconfigured,
      ctx
    )
    await waitOnExecutionContext(ctx)
    const cron = createExecutionContext()
    worker.scheduled(createScheduledController(), unconfigured, cron)
    await waitOnExecutionContext(cron)

    expect(created.status).toBe(201)
    expect(await reportRow(report.id)).toEqual({ plugin_id: report.pluginId, notified_at: null })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it("rejects a report id that belongs to someone else", async () => {
    const token = await devLogin()
    await testDb()
      .insert(pluginReports)
      .values({ ...report, details: "", userId: null, createdAt: Date.now() })

    expect((await send("/api/plugins/reports", token, report)).status).toBe(409)
  })

  it("limits each account to a fixed number of reports per hour", async () => {
    const token = await devLogin()
    const start = Date.now()
    for (let index = 0; index < reportsPerHour; index += 1) {
      const body = { ...report, id: reportId(index) }
      expect((await send("/api/plugins/reports", token, body)).status).toBe(201)
    }
    const overLimit = { ...report, id: reportId(reportsPerHour) }

    vi.setSystemTime(start + hourMs - 1)
    expect((await send("/api/plugins/reports", token, overLimit)).status).toBe(429)

    vi.setSystemTime(start + hourMs)
    expect((await send("/api/plugins/reports", token, overLimit)).status).toBe(201)
  })
})

describe("plugin consent and publisher blocks", () => {
  it("validates consent requests", async () => {
    const token = await devLogin()
    const valid = { ...consent, metadata }

    for (const body of [
      { ...valid, pluginId: "linear" },
      { ...valid, consentKey: "A".repeat(64) },
      { ...valid, noticeVersion: 2 },
      { ...valid, metadata: { ...metadata, publisher: "" } },
      { ...valid, metadata: { ...metadata, ageRating: 12 } },
      { ...valid, metadata: { ...metadata, capabilities: { tools: -1 } } }
    ]) {
      expect((await send("/api/plugins/consent", token, body)).status).toBe(400)
    }
  })

  it("accepts the consent older apps send, with every tool description, and stores only the summary", async () => {
    const token = await devLogin()
    const tools = Array.from({ length: 83 }, (_, index) => ({
      name: `tool_${index}`,
      description: "A long tool description. ".repeat(12)
    }))
    const fromOlderApp = { ...consent, metadata: { ...metadata, tools, panes: [] } }
    const oversizedReport = { ...report, details: "x".repeat(9000) }

    expect(JSON.stringify(fromOlderApp).length).toBeGreaterThan(20_000)
    expect((await send("/api/plugins/consent", token, fromOlderApp)).status).toBe(200)
    expect((await send("/api/plugins/reports", token, oversizedReport)).status).toBe(413)
    const index = await send("/api/plugins/index", token, undefined, "GET")

    expect(await index.json()).toEqual({
      entries: [
        {
          ...metadata,
          id: "app.linear/linear",
          consentKey: consent.consentKey,
          url: "https://www.codevisor.dev/plugins/app.linear%2Flinear"
        }
      ]
    })
  })

  it("lists consented plugins in the account index with universal links", async () => {
    const token = await devLogin()
    const custom = { ...consent, pluginId: "custom:mcp.example.com", consentKey: "b".repeat(64) }
    const customMetadata = { name: "Example", version: "1", publisher: "mcp.example.com" }

    expect((await send("/api/plugins/consent", token, { ...consent, metadata })).status).toBe(200)
    expect(
      (await send("/api/plugins/consent", token, { ...custom, metadata: customMetadata })).status
    ).toBe(200)
    const index = await send("/api/plugins/index", token, undefined, "GET")

    expect(index.headers.get("cache-control")).toBe("no-store")
    expect(await index.json()).toEqual({
      entries: expect.arrayContaining([
        {
          ...metadata,
          id: "app.linear/linear",
          consentKey: consent.consentKey,
          url: "https://www.codevisor.dev/plugins/app.linear%2Flinear"
        },
        {
          ...customMetadata,
          id: "custom:mcp.example.com",
          consentKey: custom.consentKey,
          url: "https://www.codevisor.dev/plugins/custom%3Amcp.example.com"
        }
      ])
    })
  })

  it("shares consent and publisher blocks across sessions and supports unblocking", async () => {
    const token = await devLogin()
    expect((await send("/api/plugins/consent", token, { ...consent, metadata })).status).toBe(200)
    expect((await send("/api/plugins/publishers/App.Linear", token, undefined, "PUT")).status).toBe(
      200
    )

    const secondSession = await devLogin()
    const preferences = await send("/api/plugins/preferences", secondSession, undefined, "GET")

    expect(await preferences.json()).toEqual({
      blockedPublishers: ["app.linear"],
      consents: [consent]
    })
    expect(
      (await send("/api/plugins/publishers/app.linear", secondSession, undefined, "DELETE")).status
    ).toBe(200)
    expect(await tableCount(pluginPublisherBlocks)).toBe(0)
  })

  it("rejects malformed publishers", async () => {
    const token = await devLogin()

    expect((await send("/api/plugins/publishers/-acme", token, undefined, "PUT")).status).toBe(400)
    expect(
      (await send(`/api/plugins/publishers/${"a".repeat(201)}`, token, undefined, "PUT")).status
    ).toBe(400)
    expect((await send("/api/plugins/publishers/acme", undefined, undefined, "PUT")).status).toBe(
      401
    )
  })
})

describe("plugin policy", () => {
  it("publishes blocks and age ratings from the database without caching", async () => {
    await testDb()
      .insert(pluginBlocks)
      .values([
        { targetKind: "plugin", target: policyPlugin },
        { targetKind: "publisher", target: "abusive.example" }
      ])
    await testDb().insert(pluginAgeRatings).values({ pluginId: policyPlugin, minimumAge: 18 })

    const response = await SELF.fetch(`${BASE}/plugins/policy`)

    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({
      supportedAgeRating: 16,
      blocks: expect.arrayContaining([
        {
          targetKind: "plugin",
          target: policyPlugin,
          reason: "This plugin is unavailable on iOS."
        },
        {
          targetKind: "publisher",
          target: "abusive.example",
          reason: "This plugin is unavailable on iOS."
        }
      ]),
      ageRatings: expect.arrayContaining([{ pluginId: policyPlugin, minimumAge: 18 }])
    })

    await testDb().delete(pluginBlocks)
    await testDb().delete(pluginAgeRatings).where(eq(pluginAgeRatings.pluginId, policyPlugin))
    expect(await (await SELF.fetch(`${BASE}/plugins/policy`)).json()).toMatchObject({ blocks: [] })
  })
})
