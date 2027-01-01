import { parseSealedPackage, type SealedRecipient } from "@codevisor/cloud-crypto/sealed-package"
import type { CloudDatabase } from "@codevisor/cloud-db"
import {
  cloudChat,
  runnerWorkspace,
  sandboxArchive,
  sandboxConsent,
  sandboxDevice,
  sandboxProfile,
  sandboxRecord,
  sandboxSecret,
  sandboxSetupLog
} from "@codevisor/cloud-db/schema"
import { and, asc, desc, eq, isNull, lt, or, sql } from "drizzle-orm"

import { archiveParts, publishArchive } from "./archive-parts.js"
import { moveLeases } from "./move-lease.js"
import { runnerWorkspaces } from "./runner-workspaces.js"
import type { SecretBox } from "./secret-box.js"
import { setupLeases } from "./setup-lease.js"

export type SecretKind =
  | "runner-key"
  | "provider-account"
  | "environment"
  | "skill-blob"
  | "git-sign-in"
  | "project-list"

export interface StoredConsent {
  readonly statementVersion: number
  readonly agreedAt: number
}

export interface StoredArchive {
  readonly sealed: string
  readonly bytes: number
  readonly createdAt: number
}

export interface SandboxStore {
  readonly runnerActivity: (
    userId: string,
    deviceId: string
  ) => Promise<{ lastActive: number; lastChat: number; live: boolean }>
  readonly workspaces: ReturnType<typeof runnerWorkspaces>
  readonly setups: ReturnType<typeof setupLeases>
  readonly moves: ReturnType<typeof moveLeases>
  readonly consent: (userId: string) => Promise<StoredConsent | undefined>
  readonly agree: (userId: string, statementVersion: number) => Promise<void>
  readonly forgetEverything: (userId: string) => Promise<void>
  readonly putSecret: (
    userId: string,
    kind: SecretKind,
    name: string,
    value: unknown
  ) => Promise<void>
  readonly secret: (userId: string, kind: SecretKind, name: string) => Promise<unknown>
  readonly secretNames: (userId: string, kind: SecretKind) => Promise<ReadonlyArray<string>>
  readonly removeSecret: (userId: string, kind: SecretKind, name: string) => Promise<void>
  readonly records: (userId: string) => Promise<ReadonlyArray<unknown>>
  readonly record: (userId: string, id: string) => Promise<unknown>
  readonly cancelProvision: (userId: string, id: string, provisionId: string) => Promise<boolean>
  readonly replaceRecord: (
    userId: string,
    id: string,
    previous: unknown,
    next: unknown
  ) => Promise<boolean>
  readonly putRecord: (userId: string, id: string, record: unknown) => Promise<void>
  readonly removeRecord: (userId: string, id: string) => Promise<void>
  readonly profiles: (userId: string) => Promise<ReadonlyArray<unknown>>
  readonly profile: (userId: string, id: string) => Promise<unknown>
  readonly putProfile: (userId: string, id: string, profile: unknown) => Promise<void>
  readonly removeProfile: (userId: string, id: string) => Promise<void>
  readonly parts: ReturnType<typeof archiveParts>
  readonly putArchive: (
    userId: string,
    sandboxId: string,
    sealed: string,
    digests?: ReadonlyArray<string>
  ) => Promise<void>
  readonly archive: (userId: string, sandboxId: string) => Promise<StoredArchive | undefined>
  readonly archiveInfo: (
    userId: string,
    sandboxId: string
  ) => Promise<Omit<StoredArchive, "sealed"> | undefined>
  readonly removeArchive: (userId: string, sandboxId: string) => Promise<void>
  readonly claimArchive: (
    userId: string,
    sandboxId: string,
    deviceId: string,
    staleBefore: number,
    supportsParts: boolean,
    importing?: boolean,
    version?: number
  ) => Promise<StoredArchive | undefined>
  readonly releaseArchive: (userId: string, sandboxId: string, deviceId: string) => Promise<void>
  readonly archivedIds: (userId: string) => Promise<ReadonlySet<string>>
  readonly addArchiveRecipients: (
    userId: string,
    sandboxId: string,
    recipients: ReadonlyArray<SealedRecipient>
  ) => Promise<number | undefined>
  readonly putDevice: (userId: string, device: StoredDevice) => Promise<void>
  readonly devices: (userId: string) => Promise<ReadonlyArray<StoredDevice>>
  readonly appendLog: (
    userId: string,
    sandboxId: string,
    lines: ReadonlyArray<string>
  ) => Promise<void>
  readonly log: (userId: string, sandboxId: string, last: number) => Promise<ReadonlyArray<LogLine>>
}

export interface StoredDevice {
  readonly deviceId: string
  readonly publicKey: string
  readonly name?: string
}

export interface LogLine {
  readonly at: number
  readonly line: string
}

const address = (userId: string, kind: SecretKind, name: string) => ({ userId, kind, name })

const parsed = (text: string | undefined): unknown =>
  text === undefined ? undefined : (JSON.parse(text) as unknown)

export const sandboxStore = (db: CloudDatabase, box: SecretBox, now = Date.now): SandboxStore => {
  return {
    workspaces: runnerWorkspaces(db, box),
    setups: setupLeases(db, now),
    moves: moveLeases(db, now),
    runnerActivity: async (userId, deviceId) => {
      const [row] = await db
        .select({
          live: sql<boolean>`bool_or(${cloudChat.turnLive} or ${cloudChat.livePromptId} is not null)`,
          last: sql<number>`max(${cloudChat.updatedAt})`.mapWith(Number)
        })
        .from(cloudChat)
        .where(and(eq(cloudChat.userId, userId), eq(cloudChat.deviceId, deviceId)))
      const last = row?.last ?? 0
      return row?.live
        ? { lastActive: now(), lastChat: 0, live: true }
        : { lastActive: last, lastChat: last, live: false }
    },
    consent: async (userId) => {
      const [row] = await db
        .select({
          statementVersion: sandboxConsent.statementVersion,
          agreedAt: sandboxConsent.agreedAt
        })
        .from(sandboxConsent)
        .where(eq(sandboxConsent.userId, userId))
      return row
    },
    agree: async (userId, statementVersion) => {
      const agreedAt = now()
      await db
        .insert(sandboxConsent)
        .values({ userId, statementVersion, agreedAt })
        .onConflictDoUpdate({
          target: sandboxConsent.userId,
          set: { statementVersion, agreedAt }
        })
    },
    forgetEverything: async (userId) => {
      await db.transaction(async (tx) => {
        await tx.delete(sandboxSecret).where(eq(sandboxSecret.userId, userId))
        await tx.delete(runnerWorkspace).where(eq(runnerWorkspace.userId, userId))
        await tx.delete(sandboxConsent).where(eq(sandboxConsent.userId, userId))
        await tx.delete(sandboxDevice).where(eq(sandboxDevice.userId, userId))
      })
    },
    putSecret: async (userId, kind, name, value) => {
      const sealed = await box.seal(
        address(userId, kind, name),
        new TextEncoder().encode(JSON.stringify(value))
      )
      const row = { keyVersion: sealed.keyVersion, sealed: sealed.sealed, updatedAt: now() }
      const insert = db.insert(sandboxSecret).values({ userId, kind, name, ...row })
      if (kind === "runner-key") {
        await insert.onConflictDoNothing()
        return
      }
      await insert.onConflictDoUpdate({
        target: [sandboxSecret.userId, sandboxSecret.kind, sandboxSecret.name],
        set: row
      })
    },
    secret: async (userId, kind, name) => {
      const [row] = await db
        .select({ keyVersion: sandboxSecret.keyVersion, sealed: sandboxSecret.sealed })
        .from(sandboxSecret)
        .where(
          and(
            eq(sandboxSecret.userId, userId),
            eq(sandboxSecret.kind, kind),
            eq(sandboxSecret.name, name)
          )
        )
      if (row === undefined) return undefined
      const plaintext = await box.open(address(userId, kind, name), row)
      return JSON.parse(new TextDecoder().decode(plaintext)) as unknown
    },
    secretNames: async (userId, kind) => {
      const rows = await db
        .select({ name: sandboxSecret.name })
        .from(sandboxSecret)
        .where(and(eq(sandboxSecret.userId, userId), eq(sandboxSecret.kind, kind)))
        .orderBy(asc(sandboxSecret.name))
      return rows.map((row) => row.name)
    },
    removeSecret: async (userId, kind, name) => {
      await db
        .delete(sandboxSecret)
        .where(
          and(
            eq(sandboxSecret.userId, userId),
            eq(sandboxSecret.kind, kind),
            eq(sandboxSecret.name, name)
          )
        )
    },
    records: async (userId) => {
      const rows = await db
        .select({ record: sandboxRecord.record })
        .from(sandboxRecord)
        .where(eq(sandboxRecord.userId, userId))
      return rows.map((row) => parsed(row.record))
    },
    record: async (userId, id) => {
      const [row] = await db
        .select({ record: sandboxRecord.record })
        .from(sandboxRecord)
        .where(and(eq(sandboxRecord.userId, userId), eq(sandboxRecord.id, id)))
      return parsed(row?.record)
    },
    cancelProvision: async (userId, id, provisionId) => {
      const [row] = await db
        .update(sandboxRecord)
        .set({
          record: sql`jsonb_set(${sandboxRecord.record}::jsonb, '{cancelled}', 'true')::text`,
          updatedAt: now()
        })
        .where(
          and(
            eq(sandboxRecord.userId, userId),
            eq(sandboxRecord.id, id),
            sql`${sandboxRecord.record}::jsonb->>'provisionId' = ${provisionId}`,
            sql`${sandboxRecord.record}::jsonb->>'state' in ('creating','bootstrapping','syncing','cloning')`
          )
        )
        .returning({ id: sandboxRecord.id })
      return row !== undefined
    },
    replaceRecord: async (userId, id, previous, next) => {
      const unchanged = sql`${sandboxRecord.record}::jsonb = ${JSON.stringify(previous)}::jsonb`
      const [saved] = await db
        .update(sandboxRecord)
        .set({ record: JSON.stringify(next), updatedAt: now() })
        .where(and(eq(sandboxRecord.userId, userId), eq(sandboxRecord.id, id), unchanged))
        .returning({ id: sandboxRecord.id })
      return saved !== undefined
    },
    putRecord: async (userId, id, record) => {
      const row = { record: JSON.stringify(record), updatedAt: now() }
      const cancelled = sql`${sandboxRecord.record}::jsonb @> '{"cancelled":true}'::jsonb`
      const keepingCheckpoint = sql`(${sandboxRecord.record}::jsonb->>'state' = 'failed'
        and (${sandboxRecord.record}::jsonb->>'restoreFrom' = ${sandboxRecord.id} or (${sandboxRecord.record}::jsonb ? 'runner' and ${sandboxRecord.record}::jsonb ? 'replacingDevice'))
        and excluded.record::jsonb->>'state' = 'archived')`
      const [saved] = await db
        .insert(sandboxRecord)
        .values({ userId, id, ...row })
        .onConflictDoUpdate({
          target: [sandboxRecord.userId, sandboxRecord.id],
          set: {
            updatedAt: row.updatedAt,
            record: sql`case when ${cancelled} and excluded.record::jsonb->>'state' = 'failed' then jsonb_set(excluded.record::jsonb, '{cancelled}', 'true')::text else excluded.record end`
          },
          setWhere: sql`not (${cancelled}) or excluded.record::jsonb->>'state' = 'failed' or ${keepingCheckpoint}`
        })
        .returning({ id: sandboxRecord.id })
      if (!saved) throw new Error("Sandbox setup was cancelled")
    },
    removeRecord: async (userId, id) => {
      await db.transaction(async (tx) => {
        await tx
          .delete(runnerWorkspace)
          .where(and(eq(runnerWorkspace.userId, userId), eq(runnerWorkspace.sandboxId, id)))
        await tx
          .delete(sandboxRecord)
          .where(and(eq(sandboxRecord.userId, userId), eq(sandboxRecord.id, id)))
        await tx
          .delete(sandboxSecret)
          .where(
            and(
              eq(sandboxSecret.userId, userId),
              eq(sandboxSecret.kind, "runner-key"),
              eq(sandboxSecret.name, id)
            )
          )
      })
    },
    profiles: async (userId) => {
      const rows = await db
        .select({ profile: sandboxProfile.profile })
        .from(sandboxProfile)
        .where(eq(sandboxProfile.userId, userId))
      return rows.map((row) => parsed(row.profile))
    },
    profile: async (userId, id) => {
      const [row] = await db
        .select({ profile: sandboxProfile.profile })
        .from(sandboxProfile)
        .where(and(eq(sandboxProfile.userId, userId), eq(sandboxProfile.id, id)))
      return parsed(row?.profile)
    },
    putProfile: async (userId, id, profile) => {
      const row = { profile: JSON.stringify(profile), updatedAt: now() }
      await db
        .insert(sandboxProfile)
        .values({ userId, id, ...row })
        .onConflictDoUpdate({ target: [sandboxProfile.userId, sandboxProfile.id], set: row })
    },
    removeProfile: async (userId, id) => {
      await db
        .delete(sandboxProfile)
        .where(and(eq(sandboxProfile.userId, userId), eq(sandboxProfile.id, id)))
    },
    parts: archiveParts(db, now),
    putArchive: (userId, sandboxId, sealed, digests) =>
      publishArchive(db, userId, sandboxId, sealed, now(), digests),
    archiveInfo: async (userId, sandboxId) => {
      const [row] = await db
        .select({ bytes: sandboxArchive.bytes, createdAt: sandboxArchive.createdAt })
        .from(sandboxArchive)
        .where(and(eq(sandboxArchive.userId, userId), eq(sandboxArchive.sandboxId, sandboxId)))
      return row
    },
    archive: async (userId, sandboxId) => {
      const [row] = await db
        .select({
          sealed: sandboxArchive.sealed,
          bytes: sandboxArchive.bytes,
          createdAt: sandboxArchive.createdAt
        })
        .from(sandboxArchive)
        .where(and(eq(sandboxArchive.userId, userId), eq(sandboxArchive.sandboxId, sandboxId)))
      return row
    },
    claimArchive: async (
      userId,
      sandboxId,
      deviceId,
      staleBefore,
      supportsParts,
      importing = false,
      version
    ) => {
      const [row] = await db
        .update(sandboxArchive)
        .set({ claimedBy: deviceId, claimedAt: now() })
        .where(
          and(
            eq(sandboxArchive.userId, userId),
            eq(sandboxArchive.sandboxId, sandboxId),
            version === undefined ? undefined : eq(sandboxArchive.createdAt, version),
            supportsParts ? undefined : isNull(sandboxArchive.partCount),
            importing ? sql`not (${deviceId} = ANY(${sandboxArchive.receivedBy}))` : undefined,
            or(
              isNull(sandboxArchive.claimedBy),
              eq(sandboxArchive.claimedBy, deviceId),
              lt(sandboxArchive.claimedAt, staleBefore)
            )
          )
        )
        .returning({
          sealed: sandboxArchive.sealed,
          bytes: sandboxArchive.bytes,
          createdAt: sandboxArchive.createdAt
        })
      return row
    },
    releaseArchive: async (userId, sandboxId, deviceId) => {
      await db
        .update(sandboxArchive)
        .set({ claimedBy: null, claimedAt: null })
        .where(
          and(
            eq(sandboxArchive.userId, userId),
            eq(sandboxArchive.sandboxId, sandboxId),
            eq(sandboxArchive.claimedBy, deviceId)
          )
        )
    },
    archivedIds: async (userId) =>
      new Set(
        (
          await db
            .select({ sandboxId: sandboxArchive.sandboxId })
            .from(sandboxArchive)
            .where(eq(sandboxArchive.userId, userId))
        ).map((row) => row.sandboxId)
      ),
    addArchiveRecipients: (userId, sandboxId, recipients) =>
      db.transaction(async (tx) => {
        const where = and(
          eq(sandboxArchive.userId, userId),
          eq(sandboxArchive.sandboxId, sandboxId)
        )
        const [row] = await tx
          .select({ sealed: sandboxArchive.sealed })
          .from(sandboxArchive)
          .where(where)
          .for("update")
        if (row === undefined) return undefined
        const sealed = parseSealedPackage(row.sealed)
        const known = new Set(sealed.recipients.map((recipient) => recipient.deviceId))
        const added = recipients.filter((recipient) => {
          if (known.has(recipient.deviceId)) return false
          known.add(recipient.deviceId)
          return true
        })
        if (added.length === 0) return 0
        const next = JSON.stringify({ ...sealed, recipients: [...sealed.recipients, ...added] })
        await tx
          .update(sandboxArchive)
          .set({
            sealed: next,
            bytes: sql`${sandboxArchive.bytes} + ${next.length - row.sealed.length}`
          })
          .where(where)
        return added.length
      }),
    putDevice: async (userId, device) => {
      const row = { publicKey: device.publicKey, name: device.name ?? null, updatedAt: now() }
      await db
        .insert(sandboxDevice)
        .values({ userId, deviceId: device.deviceId, ...row })
        .onConflictDoUpdate({ target: [sandboxDevice.userId, sandboxDevice.deviceId], set: row })
    },
    devices: async (userId) =>
      (
        await db
          .select({
            deviceId: sandboxDevice.deviceId,
            publicKey: sandboxDevice.publicKey,
            name: sandboxDevice.name
          })
          .from(sandboxDevice)
          .where(eq(sandboxDevice.userId, userId))
          .orderBy(asc(sandboxDevice.deviceId))
      ).map(({ name, ...device }) => (name === null ? device : { ...device, name })),
    removeArchive: async (userId, sandboxId) => {
      await db
        .delete(sandboxArchive)
        .where(and(eq(sandboxArchive.userId, userId), eq(sandboxArchive.sandboxId, sandboxId)))
    },
    appendLog: async (userId, sandboxId, lines) => {
      if (lines.length === 0) return
      await db.transaction(async (tx) => {
        await tx
          .select({ id: sandboxRecord.id })
          .from(sandboxRecord)
          .where(and(eq(sandboxRecord.userId, userId), eq(sandboxRecord.id, sandboxId)))
          .for("update")
        const [latest] = await tx
          .select({ seq: sandboxSetupLog.seq })
          .from(sandboxSetupLog)
          .where(and(eq(sandboxSetupLog.userId, userId), eq(sandboxSetupLog.sandboxId, sandboxId)))
          .orderBy(desc(sandboxSetupLog.seq))
          .limit(1)
        const first = (latest?.seq ?? 0) + 1
        const at = now()
        await tx
          .insert(sandboxSetupLog)
          .values(lines.map((line, index) => ({ userId, sandboxId, seq: first + index, at, line })))
      })
    },
    log: async (userId, sandboxId, last) => {
      const rows = await db
        .select({ at: sandboxSetupLog.at, line: sandboxSetupLog.line })
        .from(sandboxSetupLog)
        .where(and(eq(sandboxSetupLog.userId, userId), eq(sandboxSetupLog.sandboxId, sandboxId)))
        .orderBy(desc(sandboxSetupLog.seq))
        .limit(last)
      return rows.toReversed()
    }
  }
}
