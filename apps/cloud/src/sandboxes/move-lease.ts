import type { CloudDatabase } from "@codevisor/cloud-db"
import { sandboxRecord } from "@codevisor/cloud-db/schema"
import { and, eq, lt, or, sql } from "drizzle-orm"

import type { StoredSandbox } from "./records.js"

export const MOVE_HEARTBEAT_MS = 15_000
const LEASE_MS = MOVE_HEARTBEAT_MS * 4

export interface MoveLease {
  readonly userId: string
  readonly id: string
  readonly owner: string
}

export type MoveChanges = Pick<StoredSandbox, "move" | "providerMachineId" | "error">

const takenOver = "Another worker continues moving this sandbox"

const record = sql`${sandboxRecord.record}::jsonb`
const moveOwner = sql`${record}->'move'->>'owner'`
const isAsleep = sql`${record}->>'power' in ('paused', 'waking')`

const identified = ({ userId, id }: Pick<MoveLease, "userId" | "id">) =>
  and(eq(sandboxRecord.userId, userId), eq(sandboxRecord.id, id))

const owned = (lease: MoveLease) => and(identified(lease), sql`${moveOwner} = ${lease.owner}`)

export const moveLeases = (db: CloudDatabase, now: () => number) => ({
  claim: async (lease: MoveLease): Promise<unknown> => {
    const started = sql`coalesce(${record}->'move', '{"state":"listing"}'::jsonb)`
    const claimedMove = sql`${started} || jsonb_build_object('owner', ${lease.owner}::text)`
    const abandoned = lt(sandboxRecord.updatedAt, now() - LEASE_MS)
    const [claimed] = await db
      .update(sandboxRecord)
      .set({
        updatedAt: now(),
        record: sql`(${record} || jsonb_build_object('move', ${claimedMove}))::text`
      })
      .where(and(identified(lease), isAsleep, or(sql`${moveOwner} is null`, abandoned)))
      .returning({ record: sandboxRecord.record })
    return claimed === undefined ? undefined : JSON.parse(claimed.record)
  },
  renew: async (lease: MoveLease): Promise<void> => {
    const [renewed] = await db
      .update(sandboxRecord)
      .set({ updatedAt: now() })
      .where(owned(lease))
      .returning({ id: sandboxRecord.id })
    if (renewed === undefined) throw new Error(takenOver)
  },
  save: async (lease: MoveLease, { error, ...changes }: MoveChanges): Promise<void> => {
    const problem = error === undefined ? {} : { error }
    const patch = JSON.stringify({ ...changes, ...problem })
    const [saved] = await db
      .update(sandboxRecord)
      .set({
        updatedAt: now(),
        record: sql`((${record} - 'error') || ${patch}::jsonb)::text`
      })
      .where(owned(lease))
      .returning({ id: sandboxRecord.id })
    if (saved === undefined) throw new Error(takenOver)
  },
  askToWake: async (userId: string, id: string): Promise<void> => {
    await db
      .update(sandboxRecord)
      .set({ record: sql`((${record} - 'error') || '{"power":"waking"}'::jsonb)::text` })
      .where(identified({ userId, id }))
  }
})
