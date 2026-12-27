import type { PromptAcceptedResponse } from "@codevisor/api"
import type { CloudQueries } from "@codevisor/cloud-db"
import { cloudChatPrompt as prompt } from "@codevisor/cloud-db/schema"
import { and, eq, sql } from "drizzle-orm"
import { Effect } from "effect"
import { z } from "zod"

import { SandboxFailure } from "../sandboxes/errors.js"
import { dispatchNextPrompt, promptAddress, promptQueue, publishQueue } from "./chat-prompts.js"
import { renderTouchedItems } from "./chat-render.js"
import { saveTurnState } from "./chat-routes.js"
import { loadSession, type SessionAccess } from "./machine-session.js"
import { postgresChatRows } from "./postgres-chat-rows.js"
import { promptAttachments } from "./prompt-attachments.js"

const id = z.string().min(1).max(200)
const change = z.discriminatedUnion("action", [
  z.object({ action: z.literal("delete"), id }),
  z.object({
    action: z.literal("edit"),
    id,
    text: z.string().max(1_000_000),
    attachments: promptAttachments.optional()
  }),
  z.object({ action: z.literal("reorder"), queueItemIds: z.array(id) }),
  z.object({ action: z.literal("send-now"), id })
])

const stale = () => new SandboxFailure(409, "The queue changed. Refresh it and try again.")

const applyChange = async (
  tx: CloudQueries,
  { chatId, cipher }: SessionAccess,
  edit: z.infer<typeof change>
) => {
  const queue = await promptQueue(tx, cipher, chatId)
  const pending = and(eq(prompt.chatId, chatId), eq(prompt.state, "pending"))
  const ids = queue.map((item) => item.id)
  if (edit.action === "reorder") {
    const wanted = new Set(edit.queueItemIds)
    if (ids.length !== edit.queueItemIds.length || ids.some((itemId) => !wanted.has(itemId)))
      throw stale()
    if (!ids.length) return
    const order = sql.join(
      edit.queueItemIds.map((value) => sql`${value}`),
      sql`, `
    )
    await tx
      .update(prompt)
      .set({ position: sql`array_position(array[${order}]::text[], ${prompt.promptId})` })
      .where(pending)
    return
  }
  const current = queue.find((item) => item.id === edit.id)
  if (!current) throw stale()
  const selected = and(pending, eq(prompt.promptId, edit.id))
  if (edit.action === "delete") {
    await tx.delete(prompt).where(selected)
    return
  }
  if (edit.action === "send-now") {
    await tx
      .update(prompt)
      .set({
        position: sql`(select min(position) - 1 from ${prompt} where chat_id = ${chatId} and state = 'pending')`
      })
      .where(selected)
    return
  }
  if (!edit.text.trim() && !(edit.attachments ?? current.attachments)?.length)
    throw new SandboxFailure(400, "Empty prompt")
  const body = {
    text: edit.text,
    origin: current.origin,
    attachments: edit.attachments ?? current.attachments,
    updatedAt: new Date().toISOString()
  }
  const sealed = await cipher.seal(promptAddress(chatId, edit.id), JSON.stringify(body))
  await tx.update(prompt).set({ sealed }).where(selected)
}

export const changeQueue = async (tx: CloudQueries, access: SessionAccess, input: unknown) => {
  const parsed = change.safeParse(input)
  if (!parsed.success) throw new SandboxFailure(400, "Invalid queue request")
  const edit = parsed.data
  const { chatId, cipher, deviceId } = access
  const { chat } = await loadSession(tx, access, "update")
  await applyChange(tx, access, edit)
  const rows = postgresChatRows(tx, cipher, chat)
  const state = { turnLive: chat.turnLive, livePromptId: chat.livePromptId }
  if (edit.action === "send-now" && !state.turnLive && !state.livePromptId) {
    const command = await Effect.runPromise(dispatchNextPrompt(tx, cipher, rows, state, deviceId))
    if (command?.promptId !== edit.id) throw stale()
    await saveTurnState(tx, chatId, state)
    await Effect.runPromise(renderTouchedItems(tx, cipher, rows))
    return {
      command,
      revision: rows.revision(),
      response: {
        accepted: true,
        sessionId: chatId,
        queueItemId: edit.id,
        delivered: "sent"
      } satisfies PromptAcceptedResponse
    }
  }
  const queue = await publishQueue(tx, cipher, rows, state, deviceId)
  await Effect.runPromise(rows.flush)
  const response = () => {
    switch (edit.action) {
      case "reorder":
        return queue
      case "edit":
        return queue.find((item) => item.id === edit.id)
      case "delete":
        return {}
      default:
        return {
          accepted: true,
          sessionId: chatId,
          delivered: "queued",
          queueItemId: edit.id,
          steerDeclined: true
        } satisfies PromptAcceptedResponse
    }
  }
  return { revision: rows.revision(), response: response(), command: undefined }
}
