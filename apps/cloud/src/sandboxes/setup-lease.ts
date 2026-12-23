import type { CloudDatabase, CloudQueries } from "@codevisor/cloud-db"
import {
  runnerWorkspace,
  sandboxArchive,
  sandboxRecord,
  sandboxSecret
} from "@codevisor/cloud-db/schema"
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
    const save = async (tx: CloudQueries) => {
      const [saved] = await tx
        .update(sandboxRecord)
        .set({
          updatedAt: now(),
          record: sql`case when ${cancelled} then jsonb_set(${record}, '{cancelled}', 'true')::text else ${record}::text end`
        })
        .where(and(owned(lease), next.state === "failed" ? undefined : sql`not (${cancelled})`))
        .returning({ id: sandboxRecord.id })
      if (!saved) throw new Error("Sandbox setup was cancelled or moved to another worker")
    }
    const { workspaceId, restoreFrom } = next
    if (
      next.state !== "ready" ||
      !next.runner ||
      !workspaceId ||
      !restoreFrom ||
      restoreFrom === next.id
    )
      return save(db)
    await db.transaction(async (tx) => {
      await save(tx)
      await moveWorkspace(tx, lease.userId, workspaceId, restoreFrom, next.id)
    })
  }
})

const moveWorkspace = async (
  tx: CloudQueries,
  userId: string,
  workspaceId: string,
  source: string,
  target: string
) => {
  const [moved] = await tx
    .update(runnerWorkspace)
    .set({ sandboxId: target })
    .where(
      and(
        eq(runnerWorkspace.userId, userId),
        eq(runnerWorkspace.id, workspaceId),
        eq(runnerWorkspace.sandboxId, source)
      )
    )
    .returning({ id: runnerWorkspace.id })
  if (!moved) throw new Error("The workspace has moved to another sandbox")
  const archived = sql`${sandboxRecord.record}::jsonb->>'state' = 'archived'`
  const [retired] = await tx
    .delete(sandboxRecord)
    .where(and(eq(sandboxRecord.userId, userId), eq(sandboxRecord.id, source), archived))
    .returning({ id: sandboxRecord.id })
  if (!retired) throw new Error("The archived sandbox is no longer available")
  await tx
    .delete(sandboxArchive)
    .where(and(eq(sandboxArchive.userId, userId), eq(sandboxArchive.sandboxId, source)))
  await tx
    .delete(sandboxSecret)
    .where(
      and(
        eq(sandboxSecret.userId, userId),
        eq(sandboxSecret.kind, "runner-key"),
        eq(sandboxSecret.name, source)
      )
    )
}
