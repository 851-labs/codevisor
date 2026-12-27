import { parseSealedPackage } from "@codevisor/cloud-crypto/sealed-package"
import type { CloudDatabase } from "@codevisor/cloud-db"
import { sandboxArchive as archive, sandboxArchivePart as part } from "@codevisor/cloud-db/schema"
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm"

import type { ArchiveObjects, archiveParts } from "./archive-parts.js"
import { SandboxFailure } from "./errors.js"

const chunkSize = 4 * 1024 * 1024
const encoder = new TextEncoder()
const decoder = new TextDecoder()
const changed = () => new SandboxFailure(409, "The archive changed during import")

const chunkId = async (index: number, bytes: Uint8Array) => {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", Uint8Array.from(bytes)))
  const digest = Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("")
  return "inline:" + String(index).padStart(8, "0") + ":" + digest
}

export const retainInlineChats = async (
  db: CloudDatabase,
  objects: ArchiveObjects,
  parts: ReturnType<typeof archiveParts>,
  userId: string,
  sandboxId: string,
  deviceId: string,
  version: number
) => {
  const claimed = and(
    eq(archive.userId, userId),
    eq(archive.sandboxId, sandboxId),
    eq(archive.claimedBy, deviceId),
    eq(archive.createdAt, version)
  )
  const [row] = await db.select().from(archive).where(claimed)
  if (!row) throw changed()
  if (row.partCount !== null) return parts.received(userId, sandboxId, deviceId, version)
  const sealed = parseSealedPackage(row.sealed)
  if (!sealed.body) throw changed()
  const digests: string[] = []
  for (let start = 0; start < sealed.body.length; start += chunkSize) {
    const bytes = encoder.encode(sealed.body.slice(start, start + chunkSize))
    const digest = await chunkId(digests.length, bytes)
    await parts.upload(userId, sandboxId, digest, bytes, objects)
    digests.push(digest)
  }
  await db.transaction(async (tx) => {
    const [saved] = await tx
      .update(archive)
      .set({
        sealed: JSON.stringify({ ...sealed, body: "" }),
        partCount: digests.length,
        claimedBy: null,
        claimedAt: null,
        receivedBy: [deviceId]
      })
      .where(and(claimed, isNull(archive.partCount), eq(archive.sealed, row.sealed)))
      .returning({ id: archive.sandboxId })
    if (!saved) throw changed()
    const linked = await tx
      .update(part)
      .set({ archiveAt: version })
      .where(
        and(
          eq(part.userId, userId),
          eq(part.sandboxId, sandboxId),
          eq(part.ready, true),
          inArray(part.digest, digests)
        )
      )
      .returning({ key: part.key })
    if (linked.length !== digests.length) throw changed()
  })
}

export const restoreInlineBody = async (
  db: CloudDatabase,
  objects: ArchiveObjects | undefined,
  userId: string,
  sandboxId: string,
  saved: { sealed: string; createdAt: number }
) => {
  const sealed = parseSealedPackage(saved.sealed)
  if (sealed.body) return saved.sealed
  if (!objects) throw new SandboxFailure(503, "Sandbox file storage is unavailable")
  const rows = await db
    .select({ key: part.key, digest: part.digest, count: archive.partCount })
    .from(part)
    .innerJoin(
      archive,
      and(
        eq(archive.userId, part.userId),
        eq(archive.sandboxId, part.sandboxId),
        eq(archive.createdAt, part.archiveAt)
      )
    )
    .where(
      and(
        eq(part.userId, userId),
        eq(part.sandboxId, sandboxId),
        eq(part.archiveAt, saved.createdAt),
        sql`${part.digest} like 'inline:%'`
      )
    )
    .orderBy(asc(part.digest))
  if (!rows.length || rows[0]?.count !== rows.length) throw changed()
  const body: string[] = []
  for (const row of rows) {
    const bytes = await objects.get(row.key)
    if ((await chunkId(body.length, bytes)) !== row.digest)
      throw new SandboxFailure(502, "Damaged archive")
    body.push(decoder.decode(bytes))
  }
  return JSON.stringify({ ...sealed, body: body.join("") })
}
