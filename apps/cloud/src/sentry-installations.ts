import { eq } from "drizzle-orm"

import type { CloudQueries } from "./db/database.js"
import { sentryInstallation } from "./db/schema.js"

export const recordSentryInstallation = async (
  db: CloudQueries,
  uuid: string,
  organizationId: string
): Promise<void> => {
  await db
    .insert(sentryInstallation)
    .values({ uuid, organizationId, createdAt: Date.now() })
    .onConflictDoUpdate({ target: sentryInstallation.uuid, set: { organizationId } })
}

export const forgetSentryInstallation = async (db: CloudQueries, uuid: string): Promise<void> => {
  await db.delete(sentryInstallation).where(eq(sentryInstallation.uuid, uuid))
}

export const sentryInstallationOrganization = async (
  db: CloudQueries,
  uuid: string
): Promise<string | undefined> => {
  const [row] = await db
    .select({ organizationId: sentryInstallation.organizationId })
    .from(sentryInstallation)
    .where(eq(sentryInstallation.uuid, uuid))
    .limit(1)
  return row?.organizationId
}
