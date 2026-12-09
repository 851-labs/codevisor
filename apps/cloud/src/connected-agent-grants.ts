import type { CloudQueries } from "@codevisor/cloud-db"
import {
  oauthAccessToken,
  oauthClient,
  oauthConsent,
  oauthRefreshToken
} from "@codevisor/cloud-db/schema"
import { and, desc, eq } from "drizzle-orm"

export interface ConnectedAgentGrant {
  readonly id: string
  readonly clientId: string
  readonly clientName: string
  readonly uri: string | null
  readonly connectedAt: Date | null
}

export const findGrant = async (
  db: CloudQueries,
  userId: string,
  clientId: string
): Promise<ConnectedAgentGrant | undefined> => {
  const [grant] = await grants(db).where(
    and(eq(oauthConsent.userId, userId), eq(oauthConsent.clientId, clientId))
  )
  return grant === undefined ? undefined : named(grant)
}

export const listGrants = async (
  db: CloudQueries,
  userId: string
): Promise<ReadonlyArray<ConnectedAgentGrant>> => {
  const rows = await grants(db)
    .where(eq(oauthConsent.userId, userId))
    .orderBy(desc(oauthConsent.createdAt))
  return rows.map(named)
}

export const revokeGrant = (
  db: CloudQueries,
  userId: string,
  clientId: string
): Promise<string | undefined> =>
  db.transaction(async (tx) => {
    const [consent] = await tx
      .delete(oauthConsent)
      .where(and(eq(oauthConsent.userId, userId), eq(oauthConsent.clientId, clientId)))
      .returning({ id: oauthConsent.id })
    await tx
      .delete(oauthAccessToken)
      .where(and(eq(oauthAccessToken.userId, userId), eq(oauthAccessToken.clientId, clientId)))
    await tx
      .delete(oauthRefreshToken)
      .where(and(eq(oauthRefreshToken.userId, userId), eq(oauthRefreshToken.clientId, clientId)))
    return consent?.id
  })

const grants = (db: CloudQueries) =>
  db
    .select({
      id: oauthConsent.id,
      clientId: oauthConsent.clientId,
      name: oauthClient.name,
      uri: oauthClient.uri,
      connectedAt: oauthConsent.createdAt
    })
    .from(oauthConsent)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
    .$dynamic()

const named = (row: {
  readonly id: string
  readonly clientId: string
  readonly name: string | null
  readonly uri: string | null
  readonly connectedAt: Date | null
}): ConnectedAgentGrant => ({
  id: row.id,
  clientId: row.clientId,
  clientName: row.name?.trim() || "An app",
  uri: row.uri,
  connectedAt: row.connectedAt
})
