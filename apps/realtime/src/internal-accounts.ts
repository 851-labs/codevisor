import { CredentialCommand, decode } from "@codevisor/api"
import {
  ChatChangedBody,
  ChatCommandBody,
  LegacyAccountBody,
  MachineOriginBody,
  MachineUpdateBody,
  OAuthCallbackItemBody,
  SentryInstallationsBody,
  SessionRevocationBody,
  type MachineUpdate,
  type OAuthCallbackItem
} from "@codevisor/cloud-realtime"
import { Hono, type Context } from "hono"
import { bodyLimit } from "hono/body-limit"
import type { z } from "zod"

import type { RealtimeBindings } from "./env.js"
import { isMachineIcon } from "./hub-registry.js"
import { userHub } from "./location.js"
import { recordSentryInstallation } from "./sentry-installations.js"

export const internalAccounts = new Hono<{ Bindings: RealtimeBindings }>()

internalAccounts.get("/accounts/:userId/machines", async (c) =>
  c.json({
    machines: await hub(c).listMachines(c.req.query("connected") === "1" ? "connected" : undefined)
  })
)

internalAccounts.patch("/accounts/:userId/machines/:deviceId", async (c) => {
  const body = await parsedBody(c, MachineUpdateBody)
  const update = body === undefined ? undefined : machineUpdate(body)
  if (update === undefined || !validUpdate(update)) return invalid(c)

  return c.json({ updated: await hub(c).updateMachine(c.req.param("deviceId"), update) })
})

internalAccounts.delete("/accounts/:userId/machines/:deviceId", async (c) =>
  c.json({ removed: await hub(c).removeMachine(c.req.param("deviceId")) })
)

internalAccounts.put("/accounts/:userId/machines/:deviceId/origin", async (c) => {
  const origin = await parsedBody(c, MachineOriginBody)
  if (origin === undefined) return invalid(c)

  await hub(c).recordMachineOrigin(c.req.param("deviceId"), origin)
  return c.json({ ok: true })
})

internalAccounts.post("/accounts/:userId/machines/:deviceId/oauth-callbacks", async (c) => {
  const callback = await parsedBody(c, OAuthCallbackItemBody)
  if (callback === undefined) return invalid(c)

  return c.json(await hub(c).deliverOAuthCallback(c.req.param("deviceId"), oauthItem(callback)))
})

internalAccounts.post(
  "/accounts/:userId/credentials/:id",
  bodyLimit({ maxSize: 100_000 }),
  async (c) => {
    const id = c.req.param("id")
    const owner = c.req.query("owner")
    if (!credentialId.test(id) || owner === undefined) {
      return c.json({ error: "invalid credential id" }, 400)
    }
    const command = credentialCommandOf(await c.req.text())
    if (command === undefined) return c.json({ error: "invalid credential command" }, 400)

    c.header("Cache-Control", "no-store")
    return c.json(await hub(c).credentialCommand(id, owner, command))
  }
)

internalAccounts.get("/accounts/:userId/roles", async (c) => {
  c.header("Cache-Control", "no-store")
  return c.json({ roles: await hub(c).roleStatus() })
})

internalAccounts.post("/accounts/:userId/chats/:chatId/changed", async (c) => {
  const body = await parsedBody(c, ChatChangedBody)
  if (body === undefined) return invalid(c)

  await hub(c).chatChanged(c.req.param("chatId"), body.revision)
  return c.json({ ok: true })
})

internalAccounts.post(
  "/accounts/:userId/machines/:deviceId/chat-commands",
  bodyLimit({ maxSize: 4_200_000 }),
  async (c) => {
    const command = await parsedBody(c, ChatCommandBody)
    if (command === undefined) return invalid(c)

    return c.json(await hub(c).queueChatCommand(c.req.param("deviceId"), command))
  }
)

internalAccounts.post("/accounts/:userId/sessions/revoke", async (c) => {
  const body = await parsedBody(c, SessionRevocationBody)
  if (body === undefined) return invalid(c)

  await hub(c).revokeSessions(body.sessionIds)
  return c.json({ ok: true })
})

internalAccounts.delete("/accounts/:userId", async (c) => {
  await hub(c).deleteAccount()
  return c.json({ ok: true })
})

internalAccounts.post("/accounts/:userId/import", bodyLimit({ maxSize: 4_000_000 }), async (c) => {
  const account = await parsedBody(c, LegacyAccountBody)
  if (account === undefined) return invalid(c)

  await hub(c).importLegacy(c.req.param("userId"), account)
  return c.json({ ok: true })
})

internalAccounts.post(
  "/sentry-installations/import",
  bodyLimit({ maxSize: 1_000_000 }),
  async (c) => {
    const body = await parsedBody(c, SentryInstallationsBody)
    if (body === undefined) return invalid(c)

    await Promise.all(body.installations.map((entry) => recordSentryInstallation(c.env, entry)))
    return c.json({ ok: true })
  }
)

type InternalContext = Context<{ Bindings: RealtimeBindings }>

const credentialId = /^[a-zA-Z0-9_-]{16,100}$/

const hub = (c: InternalContext) => userHub(c.env, c.req.param("userId")!, c.req.raw)

const invalid = (c: InternalContext) => c.json({ error: "invalid request" }, 400)

const parsedBody = async <T>(c: InternalContext, schema: z.ZodType<T>): Promise<T | undefined> =>
  schema.safeParse(await c.req.json<unknown>().catch(() => undefined)).data

const machineUpdate = (body: z.infer<typeof MachineUpdateBody>): MachineUpdate => ({
  ...(body.name === undefined ? {} : { name: body.name }),
  ...(body.icon === undefined ? {} : { icon: body.icon })
})

const validUpdate = (update: MachineUpdate): boolean =>
  (update.name !== undefined || update.icon !== undefined) &&
  (update.icon === undefined || isMachineIcon(update.icon))

const oauthItem = (callback: z.infer<typeof OAuthCallbackItemBody>): OAuthCallbackItem => ({
  state: callback.state,
  ...(callback.code === undefined ? {} : { code: callback.code }),
  ...(callback.iss === undefined ? {} : { iss: callback.iss }),
  ...(callback.error === undefined ? {} : { error: callback.error })
})

const credentialCommandOf = (raw: string): CredentialCommand | undefined => {
  try {
    const command = decode(CredentialCommand)(JSON.parse(raw))
    return validCredentialCommand(command) ? command : undefined
  } catch {
    return undefined
  }
}

const validCredentialCommand = (command: CredentialCommand): boolean => {
  if ("operationId" in command && !credentialId.test(command.operationId)) return false
  if ("generation" in command && !validGeneration(command.generation)) return false
  return !("sealed" in command) || validSealed(command.sealed)
}

const validGeneration = (generation: number): boolean =>
  Number.isSafeInteger(generation) && generation >= 1

const validSealed = (sealed: string): boolean => sealed.length >= 40 && sealed.length <= 90_000
