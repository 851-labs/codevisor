import { IOS_INSTALL_PATH, IOS_MAX_BYTES, IOS_PART_BYTES, IOS_RELEASE_PATH } from "@codevisor/api"
import { fromBase64Url } from "@codevisor/cloud-crypto"
import { lockUser, type CloudDatabase } from "@codevisor/cloud-db"
import { iosRelease as release } from "@codevisor/cloud-db/schema"
import { and, count, eq, gt, isNull, lte, or, sql } from "drizzle-orm"
import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"

import { downloadBuild } from "./ios-download.js"
import { requireMachine, type MachineEnv } from "./machine-auth.js"
import type { ArchiveObjects } from "./sandboxes/archive-parts.js"

const lifetime = 15 * 60_000
const maxActive = 4
const tagBytes = 16
const metadata = z.object({
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  title: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[^\p{Cc}]+$/u),
  bundleId: z
    .string()
    .max(255)
    .regex(/^[a-zA-Z0-9.-]+$/),
  version: z
    .string()
    .max(64)
    .regex(/^[a-zA-Z0-9.-]+$/),
  size: z.int().positive().max(IOS_MAX_BYTES)
})

export const iosReleases = new Hono<MachineEnv>()
const partPath = IOS_RELEASE_PATH + "/:id/:index"
const installPath = IOS_INSTALL_PATH + "/:token/:file"

for (const path of [IOS_RELEASE_PATH, partPath, installPath]) {
  iosReleases.use(path, async (c, next) => {
    c.header("Cache-Control", "private, no-store")
    c.header("Referrer-Policy", "no-referrer")
    c.header("X-Content-Type-Options", "nosniff")
    if (c.env.IOS_DISTRIBUTION_ENABLED !== "1") return c.notFound()
    if (!c.env.sandboxRuntime?.archiveObjects) return c.body(null, 503)
    return next()
  })
}

iosReleases.get(IOS_RELEASE_PATH, requireMachine, (c) => c.json({ available: true }))

iosReleases.post(IOS_RELEASE_PATH, requireMachine, bodyLimit({ maxSize: 4096 }), async (c) => {
  const parsed = metadata.safeParse(await c.req.json().catch(() => undefined))
  if (!parsed.success) return c.body(null, 400)
  const { userId, deviceId } = c.get("machine")
  const id = crypto.randomUUID()
  const result = await c.env.DB.transaction(async (tx) => {
    await lockUser(tx, userId)
    const active = and(eq(release.userId, userId), gt(release.expiresAt, Date.now()))
    const [row] = await tx.select({ total: count() }).from(release).where(active)
    if (!row || row.total >= maxActive) return "full"
    const [created] = await tx
      .insert(release)
      .values({
        ...parsed.data,
        id,
        userId,
        machineId: deviceId,
        expiresAt: Date.now() + lifetime
      })
      .onConflictDoNothing()
      .returning({ id: release.id })
    return created ? "created" : "duplicate"
  })
  if (result === "full")
    return c.json({ error: "Too many active builds. Wait for a link to expire." }, 429)
  if (result === "duplicate") return c.body(null, 409)
  return c.json({ id }, 201)
})

const maxEncoded = Math.ceil((IOS_PART_BYTES + tagBytes) / 3) * 4
const chunk = z.object({
  bytes: z
    .string()
    .max(maxEncoded)
    .regex(/^[\w-]+$/)
})

iosReleases.put(partPath, requireMachine, bodyLimit({ maxSize: maxEncoded + 256 }), async (c) => {
  const index = Number(c.req.param("index"))
  if (!Number.isSafeInteger(index) || index < 0 || index >= IOS_MAX_BYTES / IOS_PART_BYTES)
    return c.body(null, 400)
  const data = chunk.safeParse(await c.req.json().catch(() => undefined))
  if (!data.success || data.data.bytes.length % 4 === 1) return c.body(null, 400)
  const bytes = fromBase64Url(data.data.bytes)
  const { userId, deviceId } = c.get("machine")
  const owned = and(
    eq(release.id, c.req.param("id") ?? ""),
    eq(release.userId, userId),
    eq(release.machineId, deviceId),
    eq(release.received, index),
    gt(release.expiresAt, Date.now())
  )
  const offset = index * IOS_PART_BYTES
  const key = crypto.randomUUID()
  const [reserved] = await c.env.DB.update(release)
    .set({ parts: sql`array_append(${release.parts}, ${key}::text)` })
    .where(
      and(
        owned,
        gt(release.size, offset),
        sql`cardinality(${release.parts}) = ${index}`,
        sql`least(${release.size} - ${offset}, ${IOS_PART_BYTES}) = ${bytes.length - tagBytes}`
      )
    )
    .returning({ id: release.id })
  if (!reserved) return c.body(null, 409)

  const objects = c.env.sandboxRuntime!.archiveObjects!
  await objects.put(key, bytes)
  const [saved] = await c.env.DB.update(release)
    .set({ received: index + 1 })
    .where(and(owned, gt(release.expiresAt, Date.now())))
    .returning({ expiresAt: release.expiresAt })
  if (!saved) {
    await objects.remove(key)
    return c.body(null, 410)
  }
  return c.json(saved)
})

iosReleases.get(installPath, downloadBuild)

export const collectIOSReleases = async (
  db: CloudDatabase,
  objects: ArchiveObjects,
  now: number
) => {
  const retired = or(isNull(release.userId), lte(release.expiresAt, now))
  const rows = await db
    .select({ id: release.id, parts: release.parts })
    .from(release)
    .where(retired)
    .limit(32)
  for (const row of rows) {
    for (const key of row.parts) await objects.remove(key)
    await db.delete(release).where(eq(release.id, row.id))
  }
}
