import type { CloudDatabase } from "@codevisor/cloud-db"
import { sandboxRecord } from "@codevisor/cloud-db/schema"
import { and, eq, lt, sql } from "drizzle-orm"

import type { StoredSandbox } from "./records.js"

export const SETUP_HEARTBEAT_MS = 15_000
const LEASE_MS = SETUP_HEARTBEAT_MS * 4

export interface SetupLease {
  readonly userId: string
  readonly id: string
  readonly owner: string
}

const owned = ({ userId, id, owner }: SetupLease) =>
  and(
    eq(sandboxRecord.userId, userId),
    eq(sandboxRecord.id, id),
    sql`${sandboxRecord.record}::jsonb->>'setupOwner' = ${owner}`
  )

export const setupLeases = (db: CloudDatabase, now: () => number) => ({
  renew: async (lease: SetupLease): Promise<boolean> => {
    const rows = await db
      .update(sandboxRecord)
      .set({ updatedAt: now() })
      .where(owned(lease))
      .returning({ id: sandboxRecord.id })
    return rows.length === 1
  },
  claim: async (lease: SetupLease, successor: string): Promise<unknown> => {
    const [claimed] = await db
      .update(sandboxRecord)
      .set({
        updatedAt: now(),
        record: sql`jsonb_set(${sandboxRecord.record}::jsonb, '{setupOwner}', to_jsonb(${successor}::text))::text`
      })
      .where(and(owned(lease), lt(sandboxRecord.updatedAt, now() - LEASE_MS)))
      .returning({ record: sandboxRecord.record })
    return claimed === undefined ? undefined : JSON.parse(claimed.record)
  },
  chooseHarness: async (userId: string, id: string, harnessId: string): Promise<void> => {
    await db
      .update(sandboxRecord)
      .set({
        record: sql`jsonb_set(${sandboxRecord.record}::jsonb, '{harnessId}', to_jsonb(${harnessId}::text))::text`
      })
      .where(and(eq(sandboxRecord.userId, userId), eq(sandboxRecord.id, id)))
  },
  save: async (lease: SetupLease, next: StoredSandbox): Promise<void> => {
    const cancelled = sql`${sandboxRecord.record}::jsonb @> '{"cancelled":true}'::jsonb`
    const choice = sql`jsonb_strip_nulls(jsonb_build_object('harnessId', ${sandboxRecord.record}::jsonb->'harnessId'))`
    const record = sql`(${JSON.stringify(next)}::jsonb || ${choice})`
    const [saved] = await db
      .update(sandboxRecord)
      .set({
        updatedAt: now(),
        record: sql`case when ${cancelled} then jsonb_set(${record}, '{cancelled}', 'true')::text else ${record}::text end`
      })
      .where(and(owned(lease), next.state === "failed" ? undefined : sql`not (${cancelled})`))
      .returning({ id: sandboxRecord.id })
    if (!saved) throw new Error("Sandbox setup was cancelled or moved to another worker")
  }
})
