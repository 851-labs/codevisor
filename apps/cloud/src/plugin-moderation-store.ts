import { and, count, eq, gt } from "drizzle-orm"

import type { CloudQueries } from "./db/database.js"
import { lockUser } from "./db/locks.js"
import {
  pluginAgeRatings as ageRatings,
  pluginBlocks as blocks,
  pluginConsents as consents,
  pluginPublisherBlocks as publisherBlocks,
  pluginReports as reports
} from "./db/schema.js"

export interface PluginAgeRating {
  readonly pluginId: string
  readonly minimumAge: number
}

export interface PluginConsent {
  readonly pluginId: string
  readonly consentKey: string
  readonly noticeVersion: number
  readonly metadata: Readonly<Record<string, unknown>>
}

export interface PluginReport {
  readonly id: string
  readonly pluginId: string
  readonly pluginName: string
  readonly reason: string
  readonly details: string
}

export interface ReportLimit {
  readonly perWindow: number
  readonly windowMs: number
}

export interface ConsentRow {
  readonly pluginId: string
  readonly consentKey: string
  readonly metadata: string
}

export const pluginAgeRatings = (db: CloudQueries): Promise<PluginAgeRating[]> =>
  db.select({ pluginId: ageRatings.pluginId, minimumAge: ageRatings.minimumAge }).from(ageRatings)

export const pluginBlocks = (db: CloudQueries) =>
  db
    .select({ targetKind: blocks.targetKind, target: blocks.target, reason: blocks.reason })
    .from(blocks)

export const blockedPublishersOf = async (db: CloudQueries, userId: string): Promise<string[]> => {
  const rows = await db
    .select({ publisher: publisherBlocks.publisher })
    .from(publisherBlocks)
    .where(eq(publisherBlocks.userId, userId))
  return rows.map((row) => row.publisher)
}

export const blockPublisher = async (
  db: CloudQueries,
  userId: string,
  publisher: string
): Promise<void> => {
  await db
    .insert(publisherBlocks)
    .values({ userId, publisher, createdAt: Date.now() })
    .onConflictDoNothing()
}

export const unblockPublisher = async (
  db: CloudQueries,
  userId: string,
  publisher: string
): Promise<void> => {
  await db
    .delete(publisherBlocks)
    .where(and(eq(publisherBlocks.userId, userId), eq(publisherBlocks.publisher, publisher)))
}

export const consentsOf = (db: CloudQueries, userId: string) =>
  db
    .select({
      pluginId: consents.pluginId,
      consentKey: consents.consentKey,
      noticeVersion: consents.noticeVersion
    })
    .from(consents)
    .where(eq(consents.userId, userId))

export const consentedPlugins = (db: CloudQueries, userId: string): Promise<ConsentRow[]> =>
  db
    .select({
      pluginId: consents.pluginId,
      consentKey: consents.consentKey,
      metadata: consents.metadata
    })
    .from(consents)
    .where(eq(consents.userId, userId))

export const saveConsent = async (
  db: CloudQueries,
  userId: string,
  consent: PluginConsent
): Promise<void> => {
  const row = {
    noticeVersion: consent.noticeVersion,
    createdAt: Date.now(),
    metadata: JSON.stringify(consent.metadata)
  }
  await db
    .insert(consents)
    .values({ userId, pluginId: consent.pluginId, consentKey: consent.consentKey, ...row })
    .onConflictDoUpdate({
      target: [consents.userId, consents.pluginId, consents.consentKey],
      set: row
    })
}

export const reportOwner = async (
  db: CloudQueries,
  id: string
): Promise<{ readonly userId: string | null } | undefined> => {
  const [row] = await db
    .select({ userId: reports.userId })
    .from(reports)
    .where(eq(reports.id, id))
    .limit(1)
  return row
}

export const insertReportWithinLimit = (
  db: CloudQueries,
  userId: string,
  report: PluginReport,
  limit: ReportLimit
): Promise<boolean> =>
  db.transaction(async (tx) => {
    await lockUser(tx, userId)
    const now = Date.now()
    if ((await reportsSince(tx, userId, now - limit.windowMs)) >= limit.perWindow) return false

    await tx.insert(reports).values({ ...report, userId, createdAt: now })
    return true
  })

const reportsSince = async (db: CloudQueries, userId: string, since: number): Promise<number> => {
  const [row] = await db
    .select({ total: count() })
    .from(reports)
    .where(and(eq(reports.userId, userId), gt(reports.createdAt, since)))
  return row?.total ?? 0
}
