import { Hono, type Context } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"

import { createAuth } from "./auth.js"
import type { CloudEnv } from "./env.js"
import { isPluginId, isPublisher, pluginPageUrl } from "./plugin-ids.js"
import {
  blockedPublishersOf,
  blockPublisher,
  consentedPlugins,
  consentsOf,
  insertReportWithinLimit,
  pluginAgeRatings,
  pluginBlocks,
  reportOwner,
  saveConsent,
  unblockPublisher,
  type ConsentRow
} from "./plugin-moderation-store.js"
import { notifyPluginReports } from "./plugin-reports.js"

export { pluginAgeRatings, type PluginAgeRating } from "./plugin-moderation-store.js"

export const supportedAgeRating = 16
export const reportsPerHour = 20

const maxBodyBytes = 8192
const maxConsentBodyBytes = 262_144
const consentPath = "/api/plugins/consent"

export const pluginModeration = new Hono<ModerationEnv>()

pluginModeration.use(consentPath, bodyLimit({ maxSize: maxConsentBodyBytes }))
pluginModeration.use("/api/plugins/*", (c, next) => {
  if (c.req.path === consentPath) return next()
  return bodyLimit({ maxSize: maxBodyBytes })(c, next)
})
pluginModeration.use("/api/plugins/*", async (c, next) => {
  c.header("Cache-Control", "no-store")
  const userId = await sessionUserId(c)
  if (userId === undefined) return c.json({ error: "unauthorized" }, 401)

  c.set("userId", userId)
  return next()
})

pluginModeration.get("/plugins/policy", async (c) => {
  c.header("Cache-Control", "no-store")
  const [blocks, ageRatings] = await Promise.all([
    pluginBlocks(c.env.DB),
    pluginAgeRatings(c.env.DB)
  ])
  return c.json({ supportedAgeRating, blocks, ageRatings })
})

pluginModeration.get("/api/plugins/preferences", async (c) => {
  const userId = c.get("userId")
  const [blockedPublishers, consents] = await Promise.all([
    blockedPublishersOf(c.env.DB, userId),
    consentsOf(c.env.DB, userId)
  ])
  return c.json({ blockedPublishers, consents })
})

pluginModeration.post(consentPath, async (c) => {
  const consent = ConsentRequest.safeParse(await readBody(c.req.raw))
  if (!consent.success) return c.json({ error: "invalid consent" }, 400)

  await saveConsent(c.env.DB, c.get("userId"), consent.data)
  return c.json({ ok: true })
})

pluginModeration.get("/api/plugins/index", async (c) => {
  const consents = await consentedPlugins(c.env.DB, c.get("userId"))
  return c.json({ entries: consents.map(indexEntry) })
})

pluginModeration.put("/api/plugins/publishers/:publisher", async (c) => {
  const publisher = c.req.param("publisher").toLowerCase()
  if (!isPublisher(publisher)) return c.json({ error: "invalid publisher" }, 400)

  await blockPublisher(c.env.DB, c.get("userId"), publisher)
  return c.json({ ok: true })
})

pluginModeration.delete("/api/plugins/publishers/:publisher", async (c) => {
  const publisher = c.req.param("publisher").toLowerCase()
  if (!isPublisher(publisher)) return c.json({ error: "invalid publisher" }, 400)

  await unblockPublisher(c.env.DB, c.get("userId"), publisher)
  return c.json({ ok: true })
})

pluginModeration.post("/api/plugins/reports", async (c) => {
  const report = ReportRequest.safeParse(await readBody(c.req.raw))
  if (!report.success) return c.json({ error: "invalid report" }, 400)

  const userId = c.get("userId")
  const existing = await reportOwner(c.env.DB, report.data.id)
  if (existing !== undefined) return repeatedReport(c, existing.userId, userId)

  const stored = await insertReportWithinLimit(c.env.DB, userId, report.data, reportLimit)
  if (!stored) return c.json({ error: "Please try again later." }, 429)

  c.executionCtx.waitUntil(notifyPluginReports(c.env))
  return c.json({ ok: true }, 201)
})

type ModerationEnv = { Bindings: CloudEnv; Variables: { userId: string } }

const hourMs = 3_600_000
const reportLimit = { perWindow: reportsPerHour, windowMs: hourMs }
const consentNoticeVersion = 1
const maxCapabilityCount = 10_000
const reportReasons = ["Harmful content", "Privacy or security", "Spam or abuse", "Other"] as const
const jsonRecord = z.record(z.string(), z.unknown())
const pluginId = z.string().refine(isPluginId)
const capabilityCount = z.number().int().min(0).max(maxCapabilityCount)

const ConsentMetadata = z.object({
  name: z.string().min(1).max(120),
  version: z.string().min(1).max(64),
  description: z.string().max(2000).optional(),
  ageRating: z.literal([4, 9, 13, 16, 18]).optional(),
  publisher: z.string().min(1).max(120),
  capabilities: z
    .object({
      tools: capabilityCount,
      events: capabilityCount,
      skills: capabilityCount,
      panes: capabilityCount,
      ingress: capabilityCount
    })
    .optional()
})

const ConsentRequest = z.object({
  pluginId,
  consentKey: z.string().regex(/^[a-f0-9]{64}$/),
  noticeVersion: z.literal(consentNoticeVersion),
  metadata: ConsentMetadata
})

const ReportRequest = z.object({
  id: z.string().regex(/^[a-f0-9-]{36}$/i),
  pluginId,
  pluginName: z.string().min(1).max(120),
  reason: z.enum(reportReasons),
  details: z.string().max(2000)
})

const sessionUserId = async (c: Context<ModerationEnv>): Promise<string | undefined> => {
  const session = await createAuth(c.env).api.getSession({ headers: c.req.raw.headers })
  return session?.user.id
}

const readBody = async (request: Request): Promise<unknown> =>
  await request.json().catch(() => null)

const indexEntry = (row: ConsentRow) => ({
  ...storedMetadata(row.metadata),
  id: row.pluginId,
  consentKey: row.consentKey,
  url: pluginPageUrl(row.pluginId)
})

const storedMetadata = (raw: string): Record<string, unknown> => {
  const parsed = jsonRecord.safeParse(JSON.parse(raw))
  return parsed.success ? parsed.data : {}
}

const repeatedReport = (c: Context<ModerationEnv>, owner: string | null, userId: string) => {
  if (owner === userId) return c.json({ ok: true })
  return c.json({ error: "invalid report id" }, 409)
}
