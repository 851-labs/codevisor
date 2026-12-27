import { MAX_UPLOAD_BYTES } from "@codevisor/api"
import type { CloudDatabase } from "@codevisor/cloud-db"
import { runnerFile as file, sandboxRecord } from "@codevisor/cloud-db/schema"
import { and, eq, isNull, lt, ne, notExists, or, sql } from "drizzle-orm"
import { Hono, type Context } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"

import type { CloudEnv } from "../env.js"
import type { ArchiveObjects } from "./archive-parts.js"
import { machineCallerOf } from "./caller.js"
import { SandboxFailure } from "./errors.js"
import { sandboxRecords } from "./records.js"
import { sandboxServices } from "./services.js"
import { settledSandboxRequest } from "./settings-routes.js"

export const runnerFiles = new Hono<{ Bindings: CloudEnv }>()
const path = "/api/machine/sandboxes/:sandboxId/files/:fileId"
const chunkBytes = 1024 * 1024
const envelopeBytes = 28
const day = 86_400_000
const manifest = z.object({
  expected: z
    .int()
    .min(1)
    .max(Math.ceil(MAX_UPLOAD_BYTES / chunkBytes) + 1),
  sealed: z.string().min(1).max(16384)
})

const access = async (c: Context<{ Bindings: CloudEnv }>) => {
  const { userId, deviceId } = await machineCallerOf(c.env, c.req.raw.headers)
  const { store, runtime } = sandboxServices(c.env)
  const sandbox = await sandboxRecords(store, userId).get(c.req.param("sandboxId")!)
  if (!sandbox?.runner || sandbox.deviceId !== deviceId || sandbox.state !== "ready")
    throw new SandboxFailure(403, "This runner isn't active")
  const objects = runtime.archiveObjects
  if (!objects) throw new SandboxFailure(503, "Attachment storage unavailable")
  const id = c.req.param("fileId")!
  if (!z.uuid().safeParse(id).success) throw new SandboxFailure(400, "Invalid file ID")
  const projectId = sandbox.runner.projectId
  const owned = and(eq(file.id, id), eq(file.userId, userId), eq(file.projectId, projectId))
  c.header("Cache-Control", "private, no-store")
  return { db: c.env.DB, objects, owned, id, userId, projectId }
}

runnerFiles.post(path, bodyLimit({ maxSize: 20000 }), (c) =>
  settledSandboxRequest(c, async () => {
    const { db, id, userId, projectId } = await access(c)
    const parsed = manifest.safeParse(await c.req.json().catch(() => undefined))
    if (!parsed.success) throw new SandboxFailure(400, "Invalid file metadata")
    const [saved] = await db
      .insert(file)
      .values({ id, userId, projectId, ...parsed.data, createdAt: Date.now() })
      .onConflictDoNothing()
      .returning({ id: file.id })
    if (!saved) throw new SandboxFailure(409, "File already exists")
    return c.body(null, 201)
  })
)

const position = (value: string | undefined) => {
  const index = Number(value)
  if (!Number.isSafeInteger(index) || index < 0) throw new SandboxFailure(400, "Invalid file part")
  return index
}

runnerFiles.put(path + "/:index", bodyLimit({ maxSize: chunkBytes + envelopeBytes }), (c) =>
  settledSandboxRequest(c, async () => {
    const { db, objects, owned } = await access(c)
    const index = position(c.req.param("index"))
    const bytes = new Uint8Array(await c.req.arrayBuffer())
    if (bytes.length < envelopeBytes) throw new SandboxFailure(400, "Invalid file part")
    const key = crypto.randomUUID()
    const [reserved] = await db
      .update(file)
      .set({ parts: sql`array_append(${file.parts}, ${key}::text)` })
      .where(
        and(
          owned,
          eq(file.received, index),
          lt(file.received, file.expected),
          sql`cardinality(${file.parts})=${index}`
        )
      )
      .returning({ id: file.id })
    if (!reserved) throw new SandboxFailure(409, "Unexpected attachment part")
    await objects.put(key, bytes)
    const [saved] = await db
      .update(file)
      .set({ received: index + 1 })
      .where(and(owned, eq(file.received, index)))
      .returning({ id: file.id })
    if (!saved) throw new SandboxFailure(409, "Upload expired")
    return c.body(null, 204)
  })
)

const published = async (c: Context<{ Bindings: CloudEnv }>) => {
  const { db, objects, owned } = await access(c)
  const [row] = await db
    .select()
    .from(file)
    .where(and(owned, eq(file.received, file.expected)))
  if (!row) throw new SandboxFailure(404, "No such attachment")
  return { row, objects }
}

runnerFiles.get(path, (c) =>
  settledSandboxRequest(c, async () => {
    const { row } = await published(c)
    return c.json({ sealed: row.sealed })
  })
)

runnerFiles.get(path + "/:index", (c) =>
  settledSandboxRequest(c, async () => {
    const { row, objects } = await published(c)
    const key = row.parts[position(c.req.param("index"))]
    if (!key) throw new SandboxFailure(404, "Missing attachment part")
    return c.body(Uint8Array.from(await objects.get(key)), 200, {
      "Content-Type": "application/octet-stream"
    })
  })
)

export const collectRunnerFiles = async (
  db: CloudDatabase,
  objects: ArchiveObjects,
  now: number
) => {
  const project = db
    .select({ id: sandboxRecord.id })
    .from(sandboxRecord)
    .where(
      and(
        eq(sandboxRecord.userId, file.userId),
        sql`${sandboxRecord.record}::jsonb->'runner'->>'projectId'=${file.projectId}`
      )
    )
  const retired = or(
    isNull(file.userId),
    and(lt(file.createdAt, now - day), or(ne(file.received, file.expected), notExists(project)))
  )
  const candidates = await db.select({ id: file.id }).from(file).where(retired).limit(16)
  for (const { id } of candidates) {
    const [row] = await db
      .update(file)
      .set({ userId: null })
      .where(and(eq(file.id, id), retired))
      .returning({ parts: file.parts })
    if (!row) continue
    for (const key of row.parts) await objects.remove(key)
    await db.delete(file).where(eq(file.id, id))
  }
}
