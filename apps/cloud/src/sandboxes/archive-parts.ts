import type { CloudDatabase } from "@codevisor/cloud-db"
import {
  cloudChat as chat,
  sandboxArchive as archive,
  sandboxArchivePart as part
} from "@codevisor/cloud-db/schema"
import { and, eq, inArray, isNull, lt, or, sql } from "drizzle-orm"

import { SandboxFailure } from "./errors.js"

export interface ArchiveObjects {
  readonly put: (key: string, bytes: Uint8Array) => Promise<void>
  readonly get: (key: string) => Promise<Uint8Array>
  readonly remove: (key: string) => Promise<void>
}

const stagedLifetime = 24 * 60 * 60_000
const cleanupBatch = 250

export const archiveParts = (db: CloudDatabase, now: () => number) => ({
  available: async (userId: string, sandboxId: string) => {
    const rows = await db
      .select({ digest: part.digest })
      .from(part)
      .where(and(owned(userId, sandboxId), eq(part.ready, true)))
    return rows.map((row) => row.digest)
  },
  upload: async (
    userId: string,
    sandboxId: string,
    digest: string,
    bytes: Uint8Array,
    objects: ArchiveObjects
  ) => {
    const createdAt = now()
    const [item] = await db
      .insert(part)
      .values({ userId, sandboxId, digest, key: crypto.randomUUID(), createdAt })
      .onConflictDoUpdate({
        target: [part.userId, part.sandboxId, part.digest],
        set: { createdAt }
      })
      .returning({ key: part.key, ready: part.ready })
    if (!item) throw new SandboxFailure(409, "Couldn't reserve the upload")
    if (item.ready) return
    await objects.put(item.key, bytes)
    await db.update(part).set({ ready: true }).where(eq(part.key, item.key))
  },
  read: async (
    userId: string,
    sandboxId: string,
    deviceId: string,
    digest: string,
    objects: ArchiveObjects
  ) => {
    const [row] = await db
      .select({ key: part.key })
      .from(part)
      .innerJoin(archive, belongsToArchive())
      .where(
        and(owned(userId, sandboxId), eq(part.digest, digest), eq(archive.claimedBy, deviceId))
      )
    if (!row) throw new SandboxFailure(404, "No such file in the claimed archive")
    return objects.get(row.key)
  },
  finishLegacyImport: async (userId: string, sandboxId: string) => {
    await db
      .delete(archive)
      .where(
        and(eq(archive.userId, userId), eq(archive.sandboxId, sandboxId), isNull(archive.partCount))
      )
  },
  received: async (userId: string, sandboxId: string, deviceId: string, version: number) => {
    const result = await db
      .update(archive)
      .set({
        claimedBy: null,
        claimedAt: null,
        receivedBy: sql`array_append(array_remove(${archive.receivedBy}, ${deviceId}), ${deviceId})`
      })
      .where(
        and(
          eq(archive.userId, userId),
          eq(archive.sandboxId, sandboxId),
          eq(archive.claimedBy, deviceId),
          eq(archive.createdAt, version),
          sql`${archive.partCount} is not null`
        )
      )
      .returning({ id: archive.sandboxId })
    if (!result.length) throw new SandboxFailure(409, "The saved archive changed during download")
  },
  forget: async (userId: string, sandboxId: string) => {
    await db
      .delete(archive)
      .where(
        and(
          eq(archive.userId, userId),
          eq(archive.sandboxId, sandboxId),
          sql`cardinality(${archive.receivedBy})>0`,
          isNull(archive.claimedBy)
        )
      )
  },
  finishImport: async (userId: string, sandboxId: string, deviceId: string, version: number) => {
    const result = await db
      .delete(archive)
      .where(
        and(
          eq(archive.userId, userId),
          eq(archive.sandboxId, sandboxId),
          eq(archive.claimedBy, deviceId),
          eq(archive.createdAt, version),
          isNull(archive.partCount)
        )
      )
      .returning({ id: archive.sandboxId })
    if (!result.length) throw new SandboxFailure(409, "The saved archive changed during download")
  }
})

export const publishArchive = async (
  db: CloudDatabase,
  userId: string,
  sandboxId: string,
  sealed: string,
  now: number,
  digests?: ReadonlyArray<string>
) => {
  const row = { sealed, bytes: sealed.length, createdAt: now, partCount: digests?.length ?? null }
  await db.transaction(async (tx) => {
    const [saved] = await tx
      .insert(archive)
      .values({ userId, sandboxId, ...row })
      .onConflictDoUpdate({
        target: [archive.userId, archive.sandboxId],
        ...(digests ? {} : { setWhere: isNull(archive.partCount) }),
        set: {
          ...row,
          createdAt: sql`greatest(${archive.createdAt} + 1, ${row.createdAt})`,
          claimedBy: null,
          receivedBy: [],
          claimedAt: null
        }
      })
      .returning({ version: archive.createdAt })
    if (!saved) throw new SandboxFailure(409, "Couldn't save the archive")
    if (!digests?.length) return
    const linked = await tx
      .update(part)
      .set({ archiveAt: saved.version })
      .where(
        and(
          owned(userId, sandboxId),
          eq(part.ready, true),
          sql`${part.digest} = ANY(${sql.param([...digests])}::text[])`
        )
      )
      .returning({ digest: part.digest })
    if (linked.length !== digests.length)
      throw new SandboxFailure(409, "Some files haven't finished uploading")
  })
}

export const collectArchiveParts = async (
  db: CloudDatabase,
  objects: ArchiveObjects,
  now: number
) => {
  const stale = or(
    isNull(part.userId),
    and(
      isNull(archive.sandboxId),
      isNull(chat.chatId),
      or(lt(part.createdAt, now - stagedLifetime), sql`${part.archiveAt} is not null`)
    )
  )
  const unused = await db.transaction(async (tx) => {
    const rows = await tx
      .select({ key: part.key })
      .from(part)
      .leftJoin(archive, belongsToArchive())
      .leftJoin(
        chat,
        and(
          eq(chat.userId, part.userId),
          eq(chat.chatId, part.chatId),
          eq(chat.savedVersion, part.archiveAt)
        )
      )
      .where(stale)
      .limit(cleanupBatch)
      .for("update", { of: part, skipLocked: true })
    const keys = rows.map((row) => row.key)
    if (keys.length) await tx.update(part).set({ userId: null }).where(inArray(part.key, keys))
    return keys
  })
  for (const key of unused) {
    await objects.remove(key)
    await db.delete(part).where(eq(part.key, key))
  }
}

const owned = (userId: string, sandboxId: string) =>
  and(eq(part.userId, userId), eq(part.sandboxId, sandboxId))
const belongsToArchive = () =>
  and(
    eq(archive.userId, part.userId),
    eq(archive.sandboxId, part.sandboxId),
    eq(archive.createdAt, part.archiveAt)
  )
