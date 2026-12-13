import * as schema from "@codevisor/cloud-db/schema"
import { and, desc, eq, inArray, isNotNull, lt } from "drizzle-orm"
import { Hono } from "hono"

import type { CloudEnv } from "../env.js"
import { callerOf } from "../sandboxes/caller.js"
import { SandboxFailure } from "../sandboxes/errors.js"

const pageStateKeys = ["available_commands_update", "config_option_update", "current_mode_update"]

const pageLimit = (raw: string | undefined): number => {
  const limit = Number(raw ?? 32)
  return Number.isInteger(limit) ? Math.max(1, Math.min(64, limit)) : 32
}

export const chatReadRoutes = new Hono<{ Bindings: CloudEnv }>()

chatReadRoutes.get("/api/chats/:chatId/items", async (c) => {
  try {
    const caller = await callerOf(c.env, c.req.raw.headers)
    if (caller.connectedAgent !== undefined) {
      return c.json({ error: "Only your devices can read this chat" }, 403)
    }
    const chatId = c.req.param("chatId")
    const [chat] = await c.env.DB.select()
      .from(schema.cloudChat)
      .where(eq(schema.cloudChat.chatId, chatId))
    if (chat === undefined || chat.userId !== caller.userId) {
      return c.json({ error: "No such chat" }, 404)
    }
    const rawBefore = c.req.query("before")
    const before = rawBefore === undefined ? undefined : Number(rawBefore)
    if (before !== undefined && !Number.isSafeInteger(before)) {
      return c.json({ error: "before must be a position" }, 400)
    }
    const limit = pageLimit(c.req.query("limit"))
    const item = schema.cloudChatItem
    const rows = await c.env.DB.select({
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
    const updates = await c.env.DB.select({ stateKey: state.stateKey, sealed: state.sealed })
      .from(state)
      .where(and(eq(state.chatId, chatId), inArray(state.stateKey, pageStateKeys)))
    return c.json({
      chatId,
      revision: chat.revision,
      items: page,
      ...(rows.length > limit ? { nextBefore: page[0]!.position } : {}),
      values: chat.sealedValues,
      stateUpdates: updates
    })
  } catch (cause) {
    if (cause instanceof SandboxFailure) return c.json({ error: cause.message }, cause.status)
    throw cause
  }
})
