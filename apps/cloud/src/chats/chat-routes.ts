import { EventKind } from "@codevisor/api"
import { applyChatBatch, isOrderedBatch, type ChatBatchOutcome } from "@codevisor/chat-store"
import { fromBase64Url } from "@codevisor/cloud-crypto"
import type { CloudQueries } from "@codevisor/cloud-db"
import * as schema from "@codevisor/cloud-db/schema"
import { eq } from "drizzle-orm"
import { Effect, Schema } from "effect"
import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"

import type { AuthenticatedMachine } from "../machine-auth.js"
import { requireMachine, type MachineEnv } from "../machine-auth.js"
import { accountRealtime } from "../realtime.js"
import { chatCipher, ChatKeyRejected } from "./chat-cipher.js"
import { renderTouchedItems } from "./chat-render.js"
import { postgresChatRows } from "./postgres-chat-rows.js"

export const CHAT_KEY_HEADER = "x-codevisor-chat-key"

const isEventKind = Schema.is(EventKind)

const BatchBody = z.object({
  journal: z.string().min(1).max(200),
  after: z.number().int().nonnegative(),
  events: z
    .array(
      z.object({
        seq: z.number().int().positive(),
        kind: z.string().refine(isEventKind),
        payload: z.unknown(),
        createdAt: z.string().min(1).max(64)
      })
    )
    .max(2_000)
})

type BatchResult =
  | { readonly status: "applied"; readonly outcome: ChatBatchOutcome; readonly revision: number }
  | { readonly status: "notYours" }

const lockedChat = async (tx: CloudQueries, chatId: string, machine: AuthenticatedMachine) => {
  await tx
    .insert(schema.cloudChat)
    .values({ chatId, userId: machine.userId, deviceId: machine.deviceId, updatedAt: Date.now() })
    .onConflictDoNothing()
  const [chat] = await tx
    .select()
    .from(schema.cloudChat)
    .where(eq(schema.cloudChat.chatId, chatId))
    .for("update")
  if (chat === undefined || chat.userId !== machine.userId || chat.deviceId !== machine.deviceId) {
    return undefined
  }
  return chat
}

export const chatRoutes = new Hono<MachineEnv>()

chatRoutes.use("/api/machine/chats/*", requireMachine)

chatRoutes.post(
  "/api/machine/chats/:chatId/events",
  bodyLimit({ maxSize: 16 * 1024 * 1024 }),
  async (c) => {
    const chatId = c.req.param("chatId")
    const key = decodedKey(c.req.header(CHAT_KEY_HEADER))
    if (key === undefined) return c.json({ error: "this chat's key is missing" }, 400)
    const parsed = BatchBody.safeParse(await c.req.json().catch(() => undefined))
    if (!parsed.success) return c.json({ error: "that isn't a batch of chat events" }, 400)
    const batch = {
      ...parsed.data,
      events: parsed.data.events.flatMap((event) =>
        isEventKind(event.kind) ? [{ ...event, kind: event.kind }] : []
      )
    }
    if (!isOrderedBatch(batch)) return c.json({ error: "the events are out of order" }, 400)
    try {
      const cipher = await chatCipher(key)
      const result = await c.env.DB.transaction(async (tx): Promise<BatchResult> => {
        const chat = await lockedChat(tx, chatId, c.var.machine)
        if (chat === undefined) return { status: "notYours" }
        const rows = postgresChatRows(tx, cipher, chat)
        const outcome = await Effect.runPromise(
          Effect.tap(applyChatBatch(rows, c.var.machine.deviceId, batch), () =>
            renderTouchedItems(tx, cipher, rows)
          )
        )
        return { status: "applied", outcome, revision: rows.revision() }
      })
      if (result.status === "notYours")
        return c.json({ error: "another machine runs this chat" }, 403)
      if (result.outcome.kind === "resend") {
        return c.json({ resendAfter: result.outcome.after }, 409)
      }
      if (result.outcome.itemIds.length > 0 || result.outcome.through > batch.after) {
        await accountRealtime(c.env, c.var.machine.userId, c.req.raw)
          .chatChanged(chatId, result.revision)
          .catch(() => undefined)
      }
      return c.json({ through: result.outcome.through })
    } catch (cause) {
      if (cause instanceof ChatKeyRejected) return c.json({ error: cause.message }, 403)
      throw cause
    }
  }
)

const decodedKey = (header: string | undefined): Uint8Array | undefined => {
  if (header === undefined) return undefined
  try {
    const key = fromBase64Url(header)
    return key.length === 32 ? key : undefined
  } catch {
    return undefined
  }
}
