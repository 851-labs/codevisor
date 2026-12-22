import type { CloudQueries } from "@codevisor/cloud-db"
import * as schema from "@codevisor/cloud-db/schema"
import { and, asc, desc, eq, gte, inArray, isNotNull, lt, sql } from "drizzle-orm"
import { Hono } from "hono"

import type { CloudEnv } from "../env.js"
import { callerOf } from "../sandboxes/caller.js"
import { SandboxFailure } from "../sandboxes/errors.js"
import { attentionSummary } from "./chat-attention.js"

const pageStateKeys = ["available_commands_update", "config_option_update", "current_mode_update"]

const pageLimit = (raw: string | undefined): number => {
  const limit = Number(raw ?? 32)
  return Number.isInteger(limit) ? Math.max(1, Math.min(64, limit)) : 32
}

export const chatReadRoutes = new Hono<{ Bindings: CloudEnv }>()

const ownedChat = async (env: CloudEnv, headers: Headers, chatId: string) => {
  const caller = await callerOf(env, headers)
  if (caller.connectedAgent !== undefined) {
    throw new SandboxFailure(403, "Only your devices can read this chat")
  }
  const [chat] = await env.DB.select()
    .from(schema.cloudChat)
    .where(eq(schema.cloudChat.chatId, chatId))
  if (chat === undefined || chat.userId !== caller.userId)
    throw new SandboxFailure(404, "No such chat")
  return chat
}

const position = (raw: string | undefined): number | undefined => {
  if (raw === undefined) return 0
  const value = Number(raw)
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

chatReadRoutes.post("/api/chats/:chatId/read", async (c) => {
  try {
    const chatId = c.req.param("chatId")
    await ownedChat(c.env, c.req.raw.headers, chatId)
    const body: unknown = await c.req.json().catch(() => undefined)
    const revision =
      typeof body === "object" && body !== null && "revision" in body ? body.revision : undefined
    if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) {
      return c.json({ error: "revision must be the attention revision you've seen" }, 400)
    }
    const chat = schema.cloudChat
    await c.env.DB.update(chat)
      .set({ lastSeenRevision: sql`greatest(${chat.lastSeenRevision}, ${revision})` })
      .where(eq(chat.chatId, chatId))
    return c.json({ ok: true })
  } catch (cause) {
    if (cause instanceof SandboxFailure) return c.json({ error: cause.message }, cause.status)
    throw cause
  }
})

chatReadRoutes.get("/api/chats/:chatId/items/:itemId/bodies/:entryKey/:field", async (c) => {
  try {
    const { chatId, itemId, entryKey, field } = c.req.param()
    await ownedChat(c.env, c.req.raw.headers, chatId)
    const from = position(c.req.query("position"))
    if (from === undefined) return c.json({ error: "position must be a page number" }, 400)
    let page: object | undefined
    if (field === "text") page = await textBodyPage(c.env, chatId, itemId, entryKey, from)
    else page = await fieldBodyPage(c.env, chatId, itemId, entryKey, field, from)
    if (page === undefined) return c.json({ error: "No such page" }, 404)
    return c.json(page)
  } catch (cause) {
    if (cause instanceof SandboxFailure) return c.json({ error: cause.message }, cause.status)
    throw cause
  }
})

const textBodyPage = async (
  env: CloudEnv,
  chatId: string,
  itemId: string,
  entryKey: string,
  from: number
) => {
  const entry = schema.cloudChatEntry
  const [owner] = await env.DB.select({
    revision: entry.revision,
    sealed: entry.sealed,
    category: entry.category
  })
    .from(entry)
    .where(and(eq(entry.chatId, chatId), eq(entry.itemId, itemId), eq(entry.entryKey, entryKey)))
  if (owner === undefined || (owner.category !== "text" && owner.category !== "plan"))
    return undefined
  const chunk = schema.cloudChatTextChunk
  const chunks = await env.DB.select({ position: chunk.position, sealed: chunk.sealed })
    .from(chunk)
    .where(
      and(
        eq(chunk.chatId, chatId),
        eq(chunk.itemId, itemId),
        eq(chunk.entryKey, entryKey),
        gte(chunk.position, from)
      )
    )
    .orderBy(asc(chunk.position))
    .limit(2)
  const [first, next] = chunks
  if (first === undefined) return undefined
  return {
    encoding: "text" as const,
    entryRevision: owner.revision,
    sealedEntry: owner.sealed,
    position: first.position,
    sealed: first.sealed,
    ...(next === undefined ? {} : { nextPosition: next.position })
  }
}

const fieldBodyPage = async (
  env: CloudEnv,
  chatId: string,
  itemId: string,
  entryKey: string,
  field: string,
  from: number
) => {
  const body = schema.cloudChatBodyField
  const [owner] = await env.DB.select({ revision: body.revision, encoding: body.encoding })
    .from(body)
    .where(
      and(
        eq(body.chatId, chatId),
        eq(body.itemId, itemId),
        eq(body.entryKey, entryKey),
        eq(body.field, field)
      )
    )
  if (owner === undefined) return undefined
  const chunk = schema.cloudChatBodyChunk
  const chunks = await env.DB.select({ position: chunk.position, sealed: chunk.sealed })
    .from(chunk)
    .where(
      and(
        eq(chunk.chatId, chatId),
        eq(chunk.itemId, itemId),
        eq(chunk.entryKey, entryKey),
        eq(chunk.field, field),
        gte(chunk.position, from)
      )
    )
    .orderBy(asc(chunk.position))
    .limit(2)
  const [first, next] = chunks
  if (first === undefined) return undefined
  return {
    encoding: owner.encoding === "json" ? ("json" as const) : ("text" as const),
    revision: owner.revision,
    position: first.position,
    sealed: first.sealed,
    ...(next === undefined ? {} : { nextPosition: next.position })
  }
}

chatReadRoutes.get("/api/chats/:chatId/items", async (c) => {
  try {
    const chatId = c.req.param("chatId")
    const chat = await ownedChat(c.env, c.req.raw.headers, chatId)
    return c.json(await chatPage(c.env.DB, chat, c.req.query("before"), c.req.query("limit")))
  } catch (cause) {
    if (cause instanceof SandboxFailure) return c.json({ error: cause.message }, cause.status)
    throw cause
  }
})

export const chatPage = async (
  db: CloudQueries,
  chat: typeof schema.cloudChat.$inferSelect,
  rawBefore: string | undefined,
  rawLimit: string | undefined
) => {
  const { chatId } = chat
  const before = rawBefore === undefined ? undefined : Number(rawBefore)
  if (before !== undefined && !Number.isSafeInteger(before)) {
    throw new SandboxFailure(400, "before must be a position")
  }
  const limit = pageLimit(rawLimit)
  const item = schema.cloudChatItem
  const rows = await db
    .select({
      itemId: item.itemId,
      position: item.position,
      revision: item.revision,
      updatedAt: item.updatedAt,
      rendered: item.rendered
    })
    .from(item)
    .where(
      and(
        eq(item.chatId, chatId),
        eq(item.renderable, true),
        isNotNull(item.rendered),
        ...(before === undefined ? [] : [lt(item.position, before)])
      )
    )
    .orderBy(desc(item.position))
    .limit(limit + 1)
  const page = rows.slice(0, limit).toReversed()
  const state = schema.cloudChatSessionState
  const updates = await db
    .select({ stateKey: state.stateKey, sealed: state.sealed })
    .from(state)
    .where(and(eq(state.chatId, chatId), inArray(state.stateKey, pageStateKeys)))
  return {
    chatId,
    revision: chat.revision,
    attention: attentionSummary(chat.attention, chat.lastSeenRevision),
    items: page,
    ...(rows.length > limit ? { nextBefore: page[0]!.position } : {}),
    values: chat.sealedValues,
    stateUpdates: updates
  }
}
