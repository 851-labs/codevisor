import { CHAT_KEY_HEADER } from "@codevisor/api"
import { chatCipher, ChatKeyRejected, type ChatCipher } from "@codevisor/cloud-crypto/chat-cipher"
import type { CloudQueries } from "@codevisor/cloud-db"
import * as schema from "@codevisor/cloud-db/schema"
import { and, eq } from "drizzle-orm"
import { Effect } from "effect"
import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"

import type { CloudEnv } from "../env.js"
import { callerOf } from "../sandboxes/caller.js"
import { SandboxFailure } from "../sandboxes/errors.js"
import {
  dispatchNextPrompt,
  enqueuePrompt,
  publishQueue,
  type ChatPrompt,
  type PromptCommand
} from "./chat-prompts.js"
import { renderTouchedItems } from "./chat-render.js"
import { afterCommit, decodedKey, saveTurnState } from "./chat-routes.js"
import { followSandbox } from "./follow-sandbox.js"
import { postgresChatRows } from "./postgres-chat-rows.js"
import { promptAttachments } from "./prompt-attachments.js"
import { stagePrompt } from "./prompt-delivery.js"
import { claimSteer } from "./prompt-rows.js"

const PromptBody = z.object({
  promptId: z.uuid().optional(),
  text: z.string().max(1_000_000),
  attachments: promptAttachments.optional()
})

type PromptResult =
  | {
      readonly status: "accepted"
      readonly chat: typeof schema.cloudChat.$inferSelect
      readonly revision: number
      readonly command: PromptCommand | undefined
      readonly delivered: "queued" | "sent"
    }
  | { readonly status: "missing" }

export const sendChatPrompt = (
  tx: CloudQueries,
  cipher: ChatCipher,
  chat: typeof schema.cloudChat.$inferSelect,
  promptId: string,
  prompt: ChatPrompt,
  steerTurn?: string
) =>
  Effect.gen(function* () {
    yield* Effect.promise(() => enqueuePrompt(tx, cipher, chat.chatId, promptId, prompt))
    const steer = yield* Effect.promise(() => claimSteer(tx, cipher, chat, promptId, steerTurn))
    const rows = postgresChatRows(tx, cipher, chat)
    const state = { turnLive: chat.turnLive, livePromptId: chat.livePromptId }
    const command = yield* dispatchNextPrompt(tx, cipher, rows, state, "cloud", promptId)
    if (!command) yield* Effect.promise(() => publishQueue(tx, cipher, rows, state, "cloud"))
    yield* Effect.promise(() => saveTurnState(tx, chat.chatId, state))
    yield* renderTouchedItems(tx, cipher, rows)
    chat.turnLive = state.turnLive
    chat.livePromptId = state.livePromptId
    chat.revision = rows.revision()
    return { revision: rows.revision(), command, steer }
  })

const previousDelivery = async (
  tx: CloudQueries,
  chatId: string,
  promptId: string
): Promise<"queued" | "sent" | undefined> => {
  const prompt = schema.cloudChatPrompt
  const [pending] = await tx
    .select({ state: prompt.state })
    .from(prompt)
    .where(and(eq(prompt.chatId, chatId), eq(prompt.promptId, promptId)))
  if (pending) return pending.state === "sent" ? "sent" : "queued"
  const item = schema.cloudChatItem
  const [sent] = await tx
    .select({ id: item.itemId })
    .from(item)
    .where(and(eq(item.chatId, chatId), eq(item.role, "user"), eq(item.messageId, promptId)))
    .limit(1)
  return sent ? "sent" : undefined
}

export const acceptChatPrompt = (
  tx: CloudQueries,
  cipher: ChatCipher,
  chat: typeof schema.cloudChat.$inferSelect,
  promptId: string,
  prompt: ChatPrompt,
  steerTurn?: string
) =>
  Effect.gen(function* () {
    const prior = yield* Effect.promise(() => previousDelivery(tx, chat.chatId, promptId))
    if (prior)
      return { revision: chat.revision, command: undefined, steer: undefined, delivered: prior }
    const sent = yield* sendChatPrompt(tx, cipher, chat, promptId, prompt, steerTurn)
    const delivered: "sent" | "queued" = sent.command?.promptId === promptId ? "sent" : "queued"
    return { ...sent, delivered }
  })

export const chatPromptRoutes = new Hono<{ Bindings: CloudEnv }>()

chatPromptRoutes.post(
  "/api/chats/:chatId/prompts",
  bodyLimit({ maxSize: 2_000_000 }),
  async (c) => {
    try {
      const caller = await callerOf(c.env, c.req.raw.headers)
      if (caller.connectedAgent !== undefined) {
        return c.json({ error: "Only your devices can send to this chat" }, 403)
      }
      const key = decodedKey(c.req.header(CHAT_KEY_HEADER))
      if (key === undefined) return c.json({ error: "this chat's key is missing" }, 400)
      const parsed = PromptBody.safeParse(await c.req.json().catch(() => undefined))
      const attachments = parsed.data?.attachments ?? []
      if (!parsed.success || (!parsed.data.text.trim() && !attachments.length)) {
        return c.json({ error: "that isn't a prompt" }, 400)
      }
      const chatId = c.req.param("chatId")
      const promptId = parsed.data.promptId ?? crypto.randomUUID()
      const prompt: ChatPrompt = {
        text: parsed.data.text,
        ...(attachments.length === 0 ? {} : { attachments })
      }
      const cipher = await chatCipher(key)
      const result = await c.env.DB.transaction(async (tx): Promise<PromptResult> => {
        const [chat] = await tx
          .select()
          .from(schema.cloudChat)
          .where(eq(schema.cloudChat.chatId, chatId))
          .for("update")
        if (chat === undefined || chat.userId !== caller.userId) return { status: "missing" }
        if (await Effect.runPromise(postgresChatRows(tx, cipher, chat).archived))
          throw new SandboxFailure(409, "This agent is archived.")
        const moved = await followSandbox(tx, chat, cipher, key)
        const assigned = moved?.chat ?? chat
        const sent = await Effect.runPromise(
          acceptChatPrompt(tx, cipher, assigned, promptId, prompt)
        )
        if (moved && sent.command)
          await stagePrompt(tx, cipher, chatId, sent.command, moved.sealedKey)
        return {
          status: "accepted",
          chat: assigned,
          revision: sent.revision,
          command: moved?.command ?? sent.command,
          delivered: sent.delivered
        }
      })
      if (result.status === "missing") return c.json({ error: "No such chat" }, 404)
      const rejected = await afterCommit(
        c.env,
        c.req.raw,
        result.chat,
        cipher,
        result.revision,
        result.command,
        true
      )
      return c.json(
        { promptId, delivered: rejected === promptId ? "queued" : result.delivered },
        202
      )
    } catch (cause) {
      if (cause instanceof SandboxFailure) return c.json({ error: cause.message }, cause.status)
      if (cause instanceof ChatKeyRejected) return c.json({ error: cause.message }, 403)
      throw cause
    }
  }
)
