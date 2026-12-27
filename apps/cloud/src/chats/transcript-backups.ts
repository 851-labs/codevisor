import { createHash } from "node:crypto"

import type { CloudDatabase, CloudQueries } from "@codevisor/cloud-db"
import {
  cloudChat as chat,
  sandboxArchivePart as part,
  runnerWorkspace,
  sandboxRecord
} from "@codevisor/cloud-db/schema"
import { and, asc, eq, gt, isNotNull, isNull, lte, or, sql } from "drizzle-orm"
import { z } from "zod"

import type { ArchiveObjects } from "../sandboxes/archive-parts.js"
import type { SecretBox } from "../sandboxes/secret-box.js"
import { restoreTranscript, transcriptIndex, writeTranscript } from "./transcript-pages.js"

type Chat = typeof chat.$inferSelect
type Owner = Pick<Chat, "userId" | "chatId">
const encoder = new TextEncoder()
const decoder = new TextDecoder()
const envelope = z.object({ keyVersion: z.number().int(), sealed: z.string() })
const retryDelay = 60_000
const owned = ({ userId, chatId }: Owner) => and(eq(chat.userId, userId), eq(chat.chatId, chatId))
const belongs = ({ userId, chatId }: Owner) => and(eq(part.userId, userId), eq(part.chatId, chatId))
const behind = gt(chat.backupVersion, chat.savedVersion)
const managed = or(
  sql`exists (select 1 from ${runnerWorkspace} w where w.user_id=${chat.userId} and w.id=${chat.workspaceId})`,
  sql`exists (select 1 from ${sandboxRecord} s where s.user_id=${chat.userId} and s.record::jsonb ? 'runner' and s.record::jsonb->>'deviceId'=${chat.deviceId})`
)
const address = ({ userId, chatId }: Owner, key: string) => ({
  userId,
  kind: "transcript",
  name: JSON.stringify([chatId, key])
})
const saveBlock = async (
  db: CloudDatabase,
  objects: ArchiveObjects,
  box: SecretBox,
  owner: Owner,
  digest: string,
  bytes: Uint8Array
) => {
  const createdAt = Date.now()
  const [row] = await db
    .insert(part)
    .values({ ...owner, digest, key: crypto.randomUUID(), createdAt })
    .onConflictDoUpdate({ target: [part.userId, part.chatId, part.digest], set: { createdAt } })
    .returning({ key: part.key, ready: part.ready })
  if (!row) throw new Error("Cannot reserve transcript block")
  if (!row.ready) {
    const sealed = await box.seal(address(owner, row.key), bytes)
    await objects.put(row.key, encoder.encode(JSON.stringify(sealed)))
    await db.update(part).set({ ready: true }).where(eq(part.key, row.key))
  }
  return row.key
}

const loadBlock = async (objects: ArchiveObjects, box: SecretBox, owner: Owner, key: string) => {
  const bytes = await objects.get(key)
  const sealed = envelope.parse(JSON.parse(decoder.decode(bytes)))
  return box.open(address(owner, key), sealed)
}

const publish = async (tx: CloudQueries, source: Chat, keys: Set<string>, key: string) => {
  const savedVersion = source.backupVersion
  const [saved] = await tx
    .update(chat)
    .set({ backupKey: key, savedVersion, backupRetryAt: 0 })
    .where(and(owned(source), eq(chat.savedVersion, source.savedVersion)))
    .returning({ id: chat.chatId })
  if (!saved) return
  const linked = await tx
    .update(part)
    .set({ archiveAt: savedVersion })
    .where(
      and(
        belongs(source),
        eq(part.ready, true),
        sql`${part.key} = ANY(${sql.param([...keys])}::text[])`
      )
    )
    .returning({ key: part.key })
  if (linked.length !== keys.size) throw new Error("Incomplete transcript upload")
}

const readBackup = async (
  tx: CloudQueries,
  objects: ArchiveObjects,
  box: SecretBox,
  source: Chat
) => {
  if (!source.backupKey || source.savedVersion !== source.backupVersion) return
  const read = (key: string) => loadBlock(objects, box, source, key)
  const index = transcriptIndex.parse(JSON.parse(decoder.decode(await read(source.backupKey))))
  await restoreTranscript(tx, source, index, read)
}

const storeTranscript = async (
  db: CloudDatabase,
  objects: ArchiveObjects,
  box: SecretBox,
  owner: Owner
) => {
  await db.transaction(
    async (tx) => {
      const lock = await tx.execute<{ acquired: boolean }>(
        sql`select pg_try_advisory_xact_lock(hashtextextended(${"transcript:" + owner.chatId}, 0)) as acquired`
      )
      if (!lock.rows[0]?.acquired) return
      const [source] = await tx
        .select()
        .from(chat)
        .where(and(owned(owner), behind))
      if (!source) return

      const published = await tx
        .select({ digest: part.digest, key: part.key })
        .from(part)
        .where(and(belongs(owner), eq(part.archiveAt, source.savedVersion), eq(part.ready, true)))
      const existing = new Map(published.map((row) => [row.digest, row.key]))
      const keys = new Set<string>()
      const put = async (bytes: Uint8Array) => {
        const digest = createHash("sha256").update(bytes).digest("hex")
        const key =
          existing.get(digest) ?? (await saveBlock(db, objects, box, owner, digest, bytes))
        keys.add(key)
        return key
      }
      const index = await writeTranscript(tx, source, put)
      const key = await put(encoder.encode(JSON.stringify(index)))
      await db.transaction((write) => publish(write, source, keys, key))
    },
    { isolationLevel: "repeatable read", accessMode: "read only" }
  )
}

const workspace = (userId: string, workspaceId: string) =>
  and(eq(chat.userId, userId), eq(chat.workspaceId, workspaceId))

interface BackupQueue {
  readonly active: Map<string, Promise<void>>
  tail: Promise<void>
}

const queues = new WeakMap<CloudDatabase, BackupQueue>()

export const transcriptBackups = (db: CloudDatabase, objects: ArchiveObjects, box: SecretBox) => {
  const queue = queues.get(db) ?? {
    active: new Map<string, Promise<void>>(),
    tail: Promise.resolve()
  }
  queues.set(db, queue)
  const { active } = queue
  const save = (owner: Owner) => {
    const key = JSON.stringify([owner.userId, owner.chatId])
    const current = active.get(key)
    if (current) return current
    const pending = queue.tail
      .then(() => storeTranscript(db, objects, box, owner))
      .catch(async (cause: unknown) => {
        await db
          .update(chat)
          .set({ backupRetryAt: Date.now() + retryDelay })
          .where(and(owned(owner), behind))
        throw cause
      })
      .finally(() => active.delete(key))
    queue.tail = pending.catch(() => undefined)
    active.set(key, pending)
    return pending
  }
  return {
    savePending: async () => {
      const pending = await db
        .select({ userId: chat.userId, chatId: chat.chatId })
        .from(chat)
        .where(and(behind, lte(chat.backupRetryAt, Date.now()), managed))
        .orderBy(asc(isNotNull(chat.backupKey)), asc(chat.backupRetryAt), asc(chat.updatedAt))
        .limit(32)
      for (const owner of pending)
        await save(owner).catch(() => console.error("Managed transcript backup failed. Retrying."))
    },
    saveWorkspace: async (userId: string, workspaceId: string, deviceId: string) => {
      await db
        .update(chat)
        .set({ workspaceId })
        .where(and(eq(chat.userId, userId), eq(chat.deviceId, deviceId), isNull(chat.workspaceId)))
      const dirty = and(workspace(userId, workspaceId), behind)
      const pending = await db
        .select({ userId: chat.userId, chatId: chat.chatId })
        .from(chat)
        .where(dirty)
      for (const owner of pending) await save(owner)
      const [changed] = await db.select({ id: chat.chatId }).from(chat).where(dirty).limit(1)
      if (changed) throw new Error("Chat history changed while archiving. Please try again.")
    },
    restoreWorkspace: async (userId: string, workspaceId: string) => {
      const chats = await db
        .select({ chatId: chat.chatId, userId: chat.userId })
        .from(chat)
        .where(workspace(userId, workspaceId))
      for (const owner of chats)
        await db.transaction(async (tx) => {
          const [source] = await tx
            .select()
            .from(chat)
            .where(and(owned(owner), eq(chat.workspaceId, workspaceId)))
            .for("update")
          if (source) await readBackup(tx, objects, box, source)
        })
    },
    failures: async (userId: string) =>
      db
        .select({ workspaceId: chat.workspaceId, deviceId: chat.deviceId })
        .from(chat)
        .where(and(eq(chat.userId, userId), gt(chat.backupRetryAt, 0), behind))
  }
}
