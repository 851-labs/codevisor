import type { CloudQueries } from "@codevisor/cloud-db"
import { sentryInstallation } from "@codevisor/cloud-db/schema"
import type { RealtimeClient } from "@codevisor/cloud-realtime"

import { legacyAccounts } from "./legacy-inboxes.js"

export interface ImportSummary {
  readonly accounts: number
  readonly inboxes: number
  readonly tunnelEndpoints: number
  readonly sentryInstallations: number
}

export const importLegacyDirectory = async (
  db: CloudQueries,
  realtime: RealtimeClient
): Promise<ImportSummary> => {
  const accounts = await legacyAccounts(db)
  for (const [userId, account] of accounts) await realtime.account(userId).importLegacy(account)

  const installations = await sentryInstallations(db)
  for (const batch of batches(installations, sentryBatchSize)) {
    await realtime.importSentryInstallations(batch)
  }
  return summary(accounts, installations.length)
}

const sentryBatchSize = 1_000

const sentryInstallations = (db: CloudQueries) =>
  db
    .select({ uuid: sentryInstallation.uuid, organizationId: sentryInstallation.organizationId })
    .from(sentryInstallation)

const batches = <T>(items: ReadonlyArray<T>, size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size)
  )

const summary = (
  accounts: Awaited<ReturnType<typeof legacyAccounts>>,
  installationCount: number
): ImportSummary => {
  const all = [...accounts.values()]
  return {
    accounts: all.length,
    inboxes: all.reduce((total, account) => total + account.inboxes.length, 0),
    tunnelEndpoints: all.reduce((total, account) => total + account.tunnelEndpoints.length, 0),
    sentryInstallations: installationCount
  }
}
