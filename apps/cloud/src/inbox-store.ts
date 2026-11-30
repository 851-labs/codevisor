import { toBase64Url } from "@codevisor/cloud-crypto"
import { and, count, eq } from "drizzle-orm"

import type { CloudQueries } from "./db/database.js"
import { lockUser } from "./db/locks.js"
import { inbox, inboxRoute } from "./db/schema.js"
import type { CloudBindings } from "./env.js"

export interface InboxTarget {
  readonly plugin: string
  readonly accountId: string
  readonly ingress: string
}

export const MAX_INBOXES_PER_USER = 1_000

const INBOX_ID_BYTES = 16

export const INBOXES_OFF =
  "Webhook inboxes are turned off on this Codevisor Cloud: HOOKS_BASE_URL isn't set"

export const hooksBaseUrl = (env: Pick<CloudBindings, "HOOKS_BASE_URL">): string | undefined =>
  env.HOOKS_BASE_URL || undefined

export const inboxUrl = (hooksBase: string, inboxId: string): string => `${hooksBase}/i/${inboxId}`

export const provisionInbox = (
  db: CloudQueries,
  userId: string,
  target: InboxTarget
): Promise<string | undefined> =>
  db.transaction(async (tx) => {
    await lockUser(tx, userId)
    const existing = await findInbox(tx, userId, target)
    if (existing !== undefined) return existing
    if ((await inboxCount(tx, userId)) >= MAX_INBOXES_PER_USER) return undefined

    const id = newInboxId()
    await tx.insert(inbox).values({ id, userId, ...target, createdAt: Date.now() })
    return id
  })

export const findInbox = async (
  db: CloudQueries,
  userId: string,
  target: InboxTarget
): Promise<string | undefined> => {
  const [row] = await db
    .select({ id: inbox.id })
    .from(inbox)
    .where(
      and(
        eq(inbox.userId, userId),
        eq(inbox.plugin, target.plugin),
        eq(inbox.accountId, target.accountId),
        eq(inbox.ingress, target.ingress)
      )
    )
    .limit(1)
  return row?.id
}

export const inboxOwner = async (
  db: CloudQueries,
  inboxId: string
): Promise<string | undefined> => {
  const [row] = await db
    .select({ userId: inbox.userId })
    .from(inbox)
    .where(eq(inbox.id, inboxId))
    .limit(1)
  return row?.userId
}

export const ownsInbox = async (
  db: CloudQueries,
  userId: string,
  inboxId: string
): Promise<boolean> => (await inboxOwner(db, inboxId)) === userId

export const deleteInbox = async (
  db: CloudQueries,
  userId: string,
  inboxId: string
): Promise<boolean> => {
  const deleted = await db
    .delete(inbox)
    .where(and(eq(inbox.id, inboxId), eq(inbox.userId, userId)))
    .returning({ id: inbox.id })
  return deleted.length > 0
}

export interface RoutedInbox {
  readonly id: string
  readonly userId: string
}

export const routeInbox = (
  db: CloudQueries,
  inboxId: string,
  route: string,
  routeKeys: ReadonlyArray<string>
): Promise<void> =>
  db.transaction(async (tx) => {
    const createdAt = Date.now()
    await tx
      .delete(inboxRoute)
      .where(and(eq(inboxRoute.inboxId, inboxId), eq(inboxRoute.route, route)))
    const rows = [...new Set(routeKeys)].map((routeKey) => ({
      inboxId,
      route,
      routeKey,
      createdAt
    }))
    if (rows.length > 0) await tx.insert(inboxRoute).values(rows)
  })

export const routedInboxes = (
  db: CloudQueries,
  route: string,
  routeKey: string
): Promise<ReadonlyArray<RoutedInbox>> =>
  db
    .select({ id: inbox.id, userId: inbox.userId })
    .from(inboxRoute)
    .innerJoin(inbox, eq(inbox.id, inboxRoute.inboxId))
    .where(and(eq(inboxRoute.route, route), eq(inboxRoute.routeKey, routeKey)))
    .orderBy(inbox.id)

const inboxCount = async (db: CloudQueries, userId: string): Promise<number> => {
  const [row] = await db.select({ total: count() }).from(inbox).where(eq(inbox.userId, userId))
  return row?.total ?? 0
}

const newInboxId = (): string => toBase64Url(crypto.getRandomValues(new Uint8Array(INBOX_ID_BYTES)))
