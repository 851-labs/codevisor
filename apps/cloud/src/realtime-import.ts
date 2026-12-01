import type { CloudQueries } from "@codevisor/cloud-db"
import { sentryInstallation } from "@codevisor/cloud-db/schema"
import type { LegacyAccount, RealtimeClient } from "@codevisor/cloud-realtime"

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
  const installations = await sentryInstallations(db)
  for (const batch of batches(installations, sentryBatchSize)) {
    await realtime.importSentryInstallations(batch)
  }
  const accounts = await legacyAccounts(db)
  await inParallel(inboxAccountsFirst(accounts), accountConcurrency, ([userId, account]) =>
    realtime.account(userId).importLegacy(account)
  )
  return summary(accounts, installations.length)
}

const sentryBatchSize = 1_000
const accountConcurrency = 32

type AccountEntry = [string, LegacyAccount]

const inboxAccountsFirst = (accounts: Map<string, LegacyAccount>): AccountEntry[] =>
  [...accounts].toSorted(([, first], [, second]) => second.inboxes.length - first.inboxes.length)

const inParallel = async <T>(
  items: ReadonlyArray<T>,
  concurrency: number,
  run: (item: T) => Promise<void>
): Promise<void> => {
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) await run(items[next++]!)
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker))
}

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
