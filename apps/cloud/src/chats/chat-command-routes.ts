import { CHAT_KEY_HEADER, type RunnerChatCommand } from "@codevisor/api"
import { chatAddress, chatCipher, ChatKeyRejected } from "@codevisor/cloud-crypto/chat-cipher"
import * as schema from "@codevisor/cloud-db/schema"
import { eq } from "drizzle-orm"
import { Hono, type Context } from "hono"
import { z } from "zod"

import type { CloudEnv } from "../env.js"
import { deviceHasCredential } from "../machine-invites.js"
import { accountRealtime } from "../realtime.js"
import { callerOf } from "../sandboxes/caller.js"
import { SandboxFailure } from "../sandboxes/errors.js"
import { transferChat } from "./chat-recovery.js"
import { afterCommit, decodedKey } from "./chat-routes.js"
import { initialChatValues } from "./postgres-chat-rows.js"

const StartBody = z.object({
  chatId: z.uuid(),
  deviceId: z.string().min(1).max(200),
  harnessId: z.string().min(1).max(100),
  cwd: z.string().min(1).max(4_096),
  configSelections: z.record(z.string(), z.string()).optional()
})

const AnswerBody = z.object({
  questionId: z.string().min(1).max(200),
  outcome: z.enum(["answered", "cancelled"]),
  answers: z
    .record(
      z.string(),
      z.object({ answers: z.array(z.string()).max(100), note: z.string().max(10_000).optional() })
    )
    .optional()
})

const ModeBody = z.object({ modeId: z.string().min(1).max(100) })

const TransferBody = z.object({
  fromDeviceId: z.string().min(1).max(200),
  deviceId: z.string().min(1).max(200),
  cwd: z.string().min(1).max(4_096).optional()
})

const deviceCaller = async (env: CloudEnv, headers: Headers) => {
  const caller = await callerOf(env, headers)
  if (caller.connectedAgent !== undefined) {
    throw new SandboxFailure(403, "Only your devices can run this chat")
  }
  return caller
}

export const sendCommand = async (
  env: CloudEnv,
  request: Request,
  chat: { readonly chatId: string; readonly userId: string; readonly deviceId: string },
  key: Uint8Array,
  command: RunnerChatCommand
): Promise<void> => {
  const cipher = await chatCipher(key)
  const sealed = await cipher.seal(chatAddress(chat.chatId, "command"), JSON.stringify(command))
  const { outcome } = await accountRealtime(env, chat.userId, request).queueChatCommand(
    chat.deviceId,
    { chatId: chat.chatId, sealed }
  )
  if (outcome === "unknown-device") {
    throw new SandboxFailure(409, "That machine hasn't connected to Codevisor Cloud yet")
  }
  if (outcome === "full") {
    throw new SandboxFailure(503, "That machine has too many commands waiting; try again soon")
  }
}

export const chatCommandRoutes = new Hono<{ Bindings: CloudEnv }>()

const failureOf = (cause: unknown) => {
  if (cause instanceof SandboxFailure) return { status: cause.status, error: cause.message }
  if (cause instanceof ChatKeyRejected) return { status: 403 as const, error: cause.message }
  throw cause
}

const answered = async (c: Context<{ Bindings: CloudEnv }>, work: () => Promise<Response>) => {
  try {
    return await work()
  } catch (cause) {
    const failure = failureOf(cause)
    return c.json({ error: failure.error }, failure.status)
  }
}

chatCommandRoutes.post("/api/chats", (c) =>
  answered(c, async () => {
    const caller = await deviceCaller(c.env, c.req.raw.headers)
    const key = decodedKey(c.req.header(CHAT_KEY_HEADER))
    if (key === undefined) return c.json({ error: "this chat's key is missing" }, 400)
    const parsed = StartBody.safeParse(await c.req.json().catch(() => undefined))
    if (!parsed.success) return c.json({ error: "that isn't a chat to start" }, 400)
    const body = parsed.data
    if (!(await deviceHasCredential(c.env, caller.userId, body.deviceId))) {
      return c.json({ error: "that machine isn't on your account" }, 404)
    }
    const start: RunnerChatCommand = {
      type: "start",
      commandId: crypto.randomUUID(),
      harnessId: body.harnessId,
      cwd: body.cwd,
      ...(body.configSelections === undefined ? {} : { configSelections: body.configSelections })
    }
    const cipher = await chatCipher(key)
    const sealedValues = await cipher.seal(
      chatAddress(body.chatId, "values"),
      JSON.stringify(initialChatValues(start))
    )
    const inserted = await c.env.DB.insert(schema.cloudChat)
      .values({
        chatId: body.chatId,
        userId: caller.userId,
        deviceId: body.deviceId,
        harnessId: body.harnessId,
        sealedValues,
        updatedAt: Date.now()
      })
      .onConflictDoNothing()
      .returning({ chatId: schema.cloudChat.chatId })
    if (inserted.length === 0) return c.json({ error: "that chat already exists" }, 409)
    const chat = { chatId: body.chatId, userId: caller.userId, deviceId: body.deviceId }
    await sendCommand(c.env, c.req.raw, chat, key, start).catch(async (cause: unknown) => {
      await c.env.DB.delete(schema.cloudChat).where(eq(schema.cloudChat.chatId, body.chatId))
      throw cause
    })
    return c.json({ chatId: body.chatId }, 201)
  })
)

chatCommandRoutes.post("/api/chats/:chatId/transfer", (c) =>
  answered(c, async () => {
    const { userId } = await deviceCaller(c.env, c.req.raw.headers)
    const key = decodedKey(c.req.header(CHAT_KEY_HEADER))
    if (key === undefined) return c.json({ error: "this chat's key is missing" }, 400)
    const parsed = TransferBody.safeParse(await c.req.json().catch(() => undefined))
    if (!parsed.success)
      return c.json({ error: "Choose the machines to move this chat between" }, 400)
    const { deviceId, fromDeviceId } = parsed.data
    const [registered, sourcePresent, machines] = await Promise.all([
      deviceHasCredential(c.env, userId, deviceId),
      deviceHasCredential(c.env, userId, fromDeviceId),
      accountRealtime(c.env, userId, c.req.raw).listMachines()
    ])
    if (!registered) return c.json({ error: "that machine isn't on your account" }, 404)
    if (!machines.some((machine) => machine.deviceId === deviceId))
      return c.json({ error: "That machine hasn't connected to Codevisor Cloud yet" }, 409)
    const chatId = c.req.param("chatId")
    const cipher = await chatCipher(key)
    const result = await c.env.DB.transaction((tx) =>
      transferChat(tx, cipher, { chatId, userId, ...parsed.data, sourceRemoved: !sourcePresent })
    )
    await afterCommit(
      c.env,
      c.req.raw,
      { chatId, userId, deviceId },
      cipher,
      result.revision,
      result.command
    )
    return c.json({ chatId, deviceId, interrupted: result.interrupted })
  })
)

const ownedChat = async (env: CloudEnv, headers: Headers, chatId: string) => {
  const caller = await deviceCaller(env, headers)
  const [chat] = await env.DB.select()
    .from(schema.cloudChat)
    .where(eq(schema.cloudChat.chatId, chatId))
  if (chat === undefined || chat.userId !== caller.userId) {
    throw new SandboxFailure(404, "no such chat")
  }
  return chat
}

const commandRoute = (
  path: string,
  command: (body: unknown) => RunnerChatCommand | undefined
): void => {
  chatCommandRoutes.post(path, (c) =>
    answered(c, async () => {
      const chat = await ownedChat(c.env, c.req.raw.headers, c.req.param("chatId") ?? "")
      const key = decodedKey(c.req.header(CHAT_KEY_HEADER))
      if (key === undefined) return c.json({ error: "this chat's key is missing" }, 400)
      const next = command(await c.req.json().catch(() => ({})))
      if (next === undefined) return c.json({ error: "that isn't a command for this chat" }, 400)
      await sendCommand(c.env, c.req.raw, chat, key, next)
      return c.json({ queued: true }, 202)
    })
  )
}

commandRoute("/api/chats/:chatId/cancel", () => ({
  type: "cancel",
  commandId: crypto.randomUUID()
}))

commandRoute("/api/chats/:chatId/answer", (body) => {
  const parsed = AnswerBody.safeParse(body)
  if (!parsed.success) return undefined
  return {
    type: "answer",
    commandId: crypto.randomUUID(),
    questionId: parsed.data.questionId,
    outcome: parsed.data.outcome,
    ...(parsed.data.answers === undefined ? {} : { answers: parsed.data.answers })
  }
})

commandRoute("/api/chats/:chatId/mode", (body) => {
  const parsed = ModeBody.safeParse(body)
  if (!parsed.success) return undefined
  return { type: "setMode", commandId: crypto.randomUUID(), modeId: parsed.data.modeId }
})
