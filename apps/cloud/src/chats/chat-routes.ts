import { CHAT_KEY_HEADER, EventKind } from "@codevisor/api"
import {
  applyChatBatch,
  isOrderedBatch,
  noPlatformWork,
  type ChatBatchOutcome
} from "@codevisor/chat-core"
import { fromBase64Url } from "@codevisor/cloud-crypto"
import { chatCipher, ChatKeyRejected, type ChatCipher } from "@codevisor/cloud-crypto/chat-cipher"
import type { CloudQueries } from "@codevisor/cloud-db"
import * as schema from "@codevisor/cloud-db/schema"
import { eq } from "drizzle-orm"
import { Effect, Schema } from "effect"
import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"

import type { CloudEnv } from "../env.js"
import type { AuthenticatedMachine } from "../machine-auth.js"
import { requireMachine, type MachineEnv } from "../machine-auth.js"
import { accountRealtime } from "../realtime.js"
import { SandboxFailure } from "../sandboxes/errors.js"
import { dispatchNextPrompt, type PromptCommand, type TurnState } from "./chat-prompts.js"
import { recoverChat } from "./chat-recovery.js"
import { renderTouchedItems } from "./chat-render.js"
import { cloudChatStore } from "./cloud-chat-store.js"
import type { SessionAccess } from "./machine-session.js"
import { deliverManagedChildEvents, mayNotifyParent } from "./managed-child-delivery.js"
import { postgresChatRows, type PostgresChatRows } from "./postgres-chat-rows.js"
import { deliverPrompt } from "./prompt-delivery.js"

const isEventKind = Schema.is(EventKind)

const BatchBody = z.object({
  journal: z.string().min(1).max(200),
  after: z.number().int().nonnegative(),
  events: z
    .array(
      z.object({
        seq: z.number().int().positive(),
        kind: z.string().refine(isEventKind),
        payload: z.unknown()
      })
    )
    .max(2_000)
})

type BatchResult =
  | {
      readonly status: "applied"
      readonly outcome: ChatBatchOutcome
      readonly revision: number
      readonly command: PromptCommand | undefined
    }
  | { readonly status: "retired"; readonly through: number }
  | { readonly status: "notYours" }

type ChatRecordRow = typeof schema.cloudChat.$inferSelect

interface ChatChange {
  readonly revision: number
  readonly command: PromptCommand | undefined
  readonly retry?: boolean
}

const chatForUpdate = async (tx: CloudQueries, chatId: string) => {
  const [chat] = await tx
    .select()
    .from(schema.cloudChat)
    .where(eq(schema.cloudChat.chatId, chatId))
    .for("update")
  return chat
}

const newChat = async (tx: CloudQueries, chatId: string, machine: AuthenticatedMachine) => {
  await tx
    .insert(schema.cloudChat)
    .values({ chatId, userId: machine.userId, deviceId: machine.deviceId, updatedAt: Date.now() })
    .onConflictDoNothing()
  return chatForUpdate(tx, chatId)
}

const lockedChat = async (tx: CloudQueries, chatId: string, machine: AuthenticatedMachine) => {
  const known = await chatForUpdate(tx, chatId)
  const chat = known ?? (await newChat(tx, chatId, machine))
  if (chat === undefined || chat.userId !== machine.userId || chat.deviceId !== machine.deviceId) {
    return undefined
  }
  return chat
}

const rowReceipts = (rows: PostgresChatRows) => ({
  stored: rows.receipt,
  record: rows.setReceipt
})

const turnStateChanged = (before: TurnState, after: TurnState): boolean =>
  before.turnLive !== after.turnLive || before.livePromptId !== after.livePromptId

export const saveTurnState = async (
  tx: CloudQueries,
  chatId: string,
  state: TurnState
): Promise<void> => {
  await tx
    .update(schema.cloudChat)
    .set({ turnLive: state.turnLive, livePromptId: state.livePromptId })
    .where(eq(schema.cloudChat.chatId, chatId))
}

export const afterCommit = async (
  env: CloudEnv,
  request: Request | undefined,
  chat: Pick<ChatRecordRow, "chatId" | "userId" | "deviceId">,
  cipher: ChatCipher,
  revision: number,
  command: PromptCommand | undefined,
  retry = false
) => {
  const access = { ...chat, cipher }
  const rejected = await publishChange(env, request, access, { revision, command, retry })
  if (command) await notifyParent(env, request, access, revision)
  return rejected
}

const notifyParent = async (
  env: CloudEnv,
  request: Request | undefined,
  access: SessionAccess,
  revision: number
): Promise<void> => {
  const delivery = await deliverManagedChildEvents(env, access, revision)
  if (delivery)
    await publishChange(env, request, { ...delivery.chat, cipher: access.cipher }, delivery)
}

const publishChange = async (
  env: CloudEnv,
  request: Request | undefined,
  chat: SessionAccess,
  { revision, command, retry }: ChatChange
) => {
  let rejected: string | undefined
  if (command || retry) rejected = await deliverPrompt(env, request, chat)
  await accountRealtime(env, chat.userId, request)
    .chatChanged(chat.chatId, revision)
    .catch(() => undefined)
  return rejected
}

export const chatRoutes = new Hono<MachineEnv>()

chatRoutes.use("/api/machine/chats/*", requireMachine)

chatRoutes.get("/api/machine/chats/:chatId/recovery/:promptId", async (c) => {
  c.header("Cache-Control", "no-store")
  const key = decodedKey(c.req.header(CHAT_KEY_HEADER))
  if (key === undefined) return c.json({ error: "this chat's key is missing" }, 400)
  const { chatId, promptId } = c.req.param()
  try {
    const cipher = await chatCipher(key)
    const sealed = await c.env.DB.transaction((tx) =>
      recoverChat(tx, c.var.machine, cipher, chatId, promptId)
    )
    return c.json({ sealed })
  } catch (cause) {
    if (cause instanceof SandboxFailure) return c.json({ error: cause.message }, cause.status)
    if (cause instanceof ChatKeyRejected) return c.json({ error: cause.message }, 403)
    throw cause
  }
})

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
    const { machine } = c.var
    try {
      const cipher = await chatCipher(key)
      const result = await c.env.DB.transaction(async (tx): Promise<BatchResult> => {
        const chat = await lockedChat(tx, chatId, machine)
        if (chat === undefined) return { status: "notYours" }
        const rows = postgresChatRows(tx, cipher, chat)
        if (chat.workspaceId && (await Effect.runPromise(rows.archived)))
          return { status: "retired", through: batch.events.at(-1)?.seq ?? batch.after }
        const state: TurnState = { turnLive: chat.turnLive, livePromptId: chat.livePromptId }
        const context = {
          store: cloudChatStore(tx, rows, state, machine.deviceId, cipher),
          serverId: machine.deviceId,
          sessionId: chatId,
          platform: noPlatformWork
        }
        const outcome = await applyChatBatch(context, rowReceipts(rows), batch)
        let command: PromptCommand | undefined
        if (outcome.kind === "applied") {
          command = await Effect.runPromise(
            dispatchNextPrompt(tx, cipher, rows, state, machine.deviceId)
          )
          if (turnStateChanged(chat, state)) await saveTurnState(tx, chatId, state)
          await Effect.runPromise(renderTouchedItems(tx, cipher, rows))
        }
        return { status: "applied", outcome, revision: rows.revision(), command }
      })
      if (result.status === "retired") return c.json({ through: result.through })
      if (result.status === "notYours") {
        return c.json({ error: "another machine runs this chat" }, 403)
      }
      if (result.outcome.kind === "resend") {
        return c.json({ resendAfter: result.outcome.after }, 409)
      }
      const access = { ...machine, chatId, cipher }
      if (result.outcome.applied.length > 0 || result.command !== undefined)
        await publishChange(c.env, c.req.raw, access, result)
      if (result.command || batch.events.some(mayNotifyParent))
        await notifyParent(c.env, c.req.raw, access, result.revision)
      return c.json({ through: result.outcome.through })
    } catch (cause) {
      if (cause instanceof ChatKeyRejected) return c.json({ error: cause.message }, 403)
      throw cause
    }
  }
)

export const decodedKey = (header: string | undefined): Uint8Array | undefined => {
  if (header === undefined) return undefined
  try {
    const key = fromBase64Url(header)
    return key.length === 32 ? key : undefined
  } catch {
    return undefined
  }
}
