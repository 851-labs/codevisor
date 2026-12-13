import { toBase64Url } from "@codevisor/cloud-crypto"
import { apikey, machineInvite } from "@codevisor/cloud-db/schema"
import { and, eq, gt, isNull, lte } from "drizzle-orm"
import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"

import { createAuth } from "./auth.js"
import type { CloudEnv } from "./env.js"
import { metadataDeviceId, verifyMachineKey } from "./machine-keys.js"
import { accountRealtime } from "./realtime.js"
import { CLOUD_INVITER } from "./sandboxes/invites.js"
import { sha256Hex } from "./tokens.js"

export const machineInviteRoutes = new Hono<{ Bindings: CloudEnv }>()

export const INVITE_TTL_MS = 10 * 60 * 1000

const inviterStillTrusted = (env: CloudEnv, userId: string, inviter: string): Promise<boolean> =>
  inviter === CLOUD_INVITER.deviceId
    ? Promise.resolve(true)
    : deviceHasCredential(env, userId, inviter)

export const deviceHasCredential = async (
  env: CloudEnv,
  userId: string,
  deviceId: string
): Promise<boolean> => {
  const rows = await apiKeyMetadata(env, userId)
  return rows.some((row) => metadataDeviceId(row.metadata) === deviceId)
}

machineInviteRoutes.post("/api/machine/invites", async (c) => {
  const machine = await verifyMachineKey(c.env, c.req.header("x-api-key"))
  if (machine === undefined) return c.json({ error: "invalid machine credential" }, 401)
  const now = Date.now()
  const machines = await accountRealtime(c.env, machine.userId, c.req.raw).listMachines()
  const inviterName =
    machines.find((entry) => entry.deviceId === machine.deviceId)?.name ?? "another machine"
  const ephemeralProvider = ephemeralProviderOf(await c.req.json<unknown>().catch(() => ({})))
  const token = toBase64Url(crypto.getRandomValues(new Uint8Array(32)))
  const expiresAt = now + INVITE_TTL_MS
  const tokenHash = await sha256Hex(token)
  await c.env.DB.transaction(async (tx) => {
    await tx
      .delete(machineInvite)
      .where(and(eq(machineInvite.userId, machine.userId), lte(machineInvite.expiresAt, now)))
    await tx.insert(machineInvite).values({
      tokenHash,
      userId: machine.userId,
      createdByDeviceId: machine.deviceId,
      createdByName: inviterName,
      createdAt: now,
      expiresAt,
      ephemeralProvider
    })
  })
  c.header("Cache-Control", "no-store")
  return c.json({ token, expiresAt: new Date(expiresAt).toISOString() })
})

interface RedeemBody {
  readonly token?: unknown
  readonly name?: unknown
  readonly deviceId?: unknown
  readonly publicKey?: unknown
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

machineInviteRoutes.post(
  "/api/machine/invites/redeem",
  bodyLimit({ maxSize: 8_192 }),
  async (c) => {
    const body = (await c.req.json<RedeemBody>().catch(() => ({}))) as RedeemBody
    if (
      typeof body.token !== "string" ||
      body.token.length < 20 ||
      body.token.length > 200 ||
      typeof body.deviceId !== "string" ||
      !UUID.test(body.deviceId) ||
      typeof body.publicKey !== "string" ||
      body.publicKey.length < 20 ||
      body.publicKey.length > 200 ||
      typeof body.name !== "string" ||
      body.name.trim().length === 0 ||
      body.name.length > 120
    ) {
      return c.json({ error: "invalid invite redemption" }, 400)
    }
    const now = Date.now()
    const invite = await redeemInvite(c.env, await sha256Hex(body.token), body.deviceId, now)
    if (invite === undefined) {
      return c.json({ error: "This invite is invalid, expired, or already used." }, 401)
    }
    if (!(await inviterStillTrusted(c.env, invite.userId, invite.createdByDeviceId))) {
      return c.json({ error: "This invite is no longer valid." }, 401)
    }
    const name = body.name.trim()
    const created = await createAuth(c.env).api.createApiKey({
      body: {
        userId: invite.userId,
        name: name.slice(0, 32),
        metadata: { deviceId: body.deviceId, publicKey: body.publicKey }
      }
    })
    await accountRealtime(c.env, invite.userId, c.req.raw).recordMachineOrigin(body.deviceId, {
      addedBy: { deviceId: invite.createdByDeviceId, name: invite.createdByName },
      ephemeralProvider: invite.ephemeralProvider
    })
    c.header("Cache-Control", "no-store")
    return c.json({ key: created.key })
  }
)

const PROVIDER_ID = /^[a-z0-9-]{1,32}$/

const ephemeralProviderOf = (body: unknown): string | null => {
  if (typeof body !== "object" || body === null || !("ephemeral" in body)) return null
  const { ephemeral } = body
  if (typeof ephemeral !== "object" || ephemeral === null || !("provider" in ephemeral)) return null
  return typeof ephemeral.provider === "string" && PROVIDER_ID.test(ephemeral.provider)
    ? ephemeral.provider
    : null
}

const redeemInvite = async (env: CloudEnv, tokenHash: string, deviceId: string, now: number) => {
  const [invite] = await env.DB.update(machineInvite)
    .set({ redeemedAt: now, redeemedDeviceId: deviceId })
    .where(
      and(
        eq(machineInvite.tokenHash, tokenHash),
        isNull(machineInvite.redeemedAt),
        gt(machineInvite.expiresAt, now)
      )
    )
    .returning({
      userId: machineInvite.userId,
      createdByDeviceId: machineInvite.createdByDeviceId,
      createdByName: machineInvite.createdByName,
      ephemeralProvider: machineInvite.ephemeralProvider
    })
  return invite
}

const apiKeyMetadata = (env: CloudEnv, userId: string) =>
  env.DB.select({ metadata: apikey.metadata }).from(apikey).where(eq(apikey.referenceId, userId))
