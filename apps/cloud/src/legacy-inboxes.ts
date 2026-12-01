import type { CloudQueries } from "@codevisor/cloud-db"
import { inbox, inboxRoute, tunnelEndpoint } from "@codevisor/cloud-db/schema"
import type { LegacyAccount, LegacyInbox, LegacyTunnelEndpoint } from "@codevisor/cloud-realtime"
import { and, eq, inArray } from "drizzle-orm"

export interface InboxTarget {
  readonly plugin: string
  readonly accountId: string
  readonly ingress: string
}

export const legacyInbox = async (
  db: CloudQueries,
  userId: string,
  target: InboxTarget
): Promise<LegacyInbox | undefined> => {
  const [row] = await db
    .select()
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
  if (row === undefined) return undefined

  const [withRoutes] = await withRouteKeys(db, [row])
  return withRoutes
}

export const legacyAccounts = async (db: CloudQueries): Promise<Map<string, LegacyAccount>> => {
  const accounts = new Map<string, MutableAccount>()
  const rows = await db.select().from(inbox).orderBy(inbox.userId, inbox.id)
  for (const legacy of await withRouteKeys(db, rows)) {
    accountFor(accounts, legacy.userId).inboxes.push(legacy)
  }
  for (const endpoint of await db.select().from(tunnelEndpoint)) {
    accountFor(accounts, endpoint.userId).tunnelEndpoints.push({
      endpointId: endpoint.endpointId,
      deviceId: endpoint.deviceId,
      kind: endpoint.kind
    })
  }
  return accounts
}

export const forgetLegacyInbox = async (
  db: CloudQueries,
  userId: string,
  inboxId: string
): Promise<void> => {
  await db.delete(inbox).where(and(eq(inbox.id, inboxId), eq(inbox.userId, userId)))
}

export const forgetLegacyTunnelEndpoints = async (
  db: CloudQueries,
  userId: string,
  deviceId: string
): Promise<void> => {
  await db
    .delete(tunnelEndpoint)
    .where(and(eq(tunnelEndpoint.userId, userId), eq(tunnelEndpoint.deviceId, deviceId)))
}

type InboxRow = typeof inbox.$inferSelect

interface MutableAccount {
  readonly inboxes: LegacyInbox[]
  readonly tunnelEndpoints: LegacyTunnelEndpoint[]
}

const accountFor = (accounts: Map<string, MutableAccount>, userId: string): MutableAccount => {
  const existing = accounts.get(userId)
  if (existing !== undefined) return existing

  const created: MutableAccount = { inboxes: [], tunnelEndpoints: [] }
  accounts.set(userId, created)
  return created
}

const withRouteKeys = async (
  db: CloudQueries,
  rows: ReadonlyArray<InboxRow>
): Promise<Array<LegacyInbox & { readonly userId: string }>> => {
  const keys = await routeKeysFor(
    db,
    rows.map((row) => row.id)
  )
  return rows.map((row) => ({
    id: row.id,
    userId: row.userId,
    plugin: row.plugin,
    accountId: row.accountId,
    ingress: row.ingress,
    createdAt: row.createdAt,
    routes: routesOf(keys.filter((key) => key.inboxId === row.id))
  }))
}

const routeKeysFor = async (db: CloudQueries, inboxIds: string[]) => {
  if (inboxIds.length === 0) return []
  return db
    .select({ inboxId: inboxRoute.inboxId, route: inboxRoute.route, routeKey: inboxRoute.routeKey })
    .from(inboxRoute)
    .where(inArray(inboxRoute.inboxId, inboxIds))
}

const routesOf = (
  keys: ReadonlyArray<{ readonly route: string; readonly routeKey: string }>
): Record<string, string[]> => {
  const routes: Record<string, string[]> = {}
  for (const key of keys) (routes[key.route] ??= []).push(key.routeKey)
  return routes
}
