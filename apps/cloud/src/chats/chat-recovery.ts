import type { RunnerChatRecovery } from "@codevisor/api"
import { applyRuntimeEvent, noPlatformWork } from "@codevisor/chat-core"
import { conversationRecap } from "@codevisor/chat-store"
import { chatAddress, type ChatCipher } from "@codevisor/cloud-crypto/chat-cipher"
import type { CloudQueries } from "@codevisor/cloud-db"
import * as schema from "@codevisor/cloud-db/schema"
import { and, desc, eq, inArray, isNotNull, lt } from "drizzle-orm"
import { Effect, Schema } from "effect"

import type { AuthenticatedMachine } from "../machine-auth.js"
import { SandboxFailure } from "../sandboxes/errors.js"
import { dispatchNextPrompt } from "./chat-prompts.js"
import { renderTouchedItems } from "./chat-render.js"
import { cloudChatStore } from "./cloud-chat-store.js"
import { decodeChatValues, postgresChatRows } from "./postgres-chat-rows.js"

type Chat = typeof schema.cloudChat.$inferSelect

const decodeMessage = Schema.decodeUnknownSync(
  Schema.Struct({ role: Schema.Literals(["user", "assistant"]), text: Schema.String })
)

const earlierConversation = async (
  tx: CloudQueries,
  cipher: ChatCipher,
  chatId: string,
  promptId: string
) => {
  const item = schema.cloudChatItem
  const [prompt] = await tx
    .select({ position: item.position })
    .from(item)
    .where(and(eq(item.chatId, chatId), eq(item.role, "user"), eq(item.messageId, promptId)))
  if (prompt === undefined) throw new SandboxFailure(422, "That prompt isn't in the transcript")
  const recent = await tx
    .select({ id: item.itemId, rendered: item.rendered })
    .from(item)
    .where(
      and(
        eq(item.chatId, chatId),
        lt(item.position, prompt.position),
        inArray(item.role, ["user", "assistant"]),
        eq(item.renderable, true),
        isNotNull(item.rendered)
      )
    )
    .orderBy(desc(item.position))
    .limit(50)
  const messages = await Promise.all(
    recent.toReversed().map(async (row) => {
      const raw = await cipher.open(chatAddress(chatId, "rendered", row.id), row.rendered!)
      return decodeMessage(JSON.parse(raw))
    })
  )
  return conversationRecap(messages)
}

const savedValues = async (chat: Chat, cipher: ChatCipher) => {
  if (chat.sealedValues === null) throw new SandboxFailure(422, "This chat has no saved settings")
  return decodeChatValues(await cipher.open(chatAddress(chat.chatId, "values"), chat.sealedValues))
}

export const recoverChat = async (
  tx: CloudQueries,
  machine: AuthenticatedMachine,
  cipher: ChatCipher,
  chatId: string,
  promptId: string
): Promise<string> => {
  const [chat] = await tx
    .select()
    .from(schema.cloudChat)
    .where(eq(schema.cloudChat.chatId, chatId))
    .for("share")
  if (chat === undefined || chat.userId !== machine.userId || chat.deviceId !== machine.deviceId)
    throw new SandboxFailure(404, "No such chat on this machine")
  if (chat.livePromptId !== promptId)
    throw new SandboxFailure(409, "That prompt is no longer active")
  const { runnerStart } = await savedValues(chat, cipher)
  if (!runnerStart) throw new SandboxFailure(422, "This chat has no saved launch settings")
  const recovery: RunnerChatRecovery = {
    start: runnerStart,
    recap: await earlierConversation(tx, cipher, chatId, promptId)
  }
  return cipher.seal(chatAddress(chatId, "recovery", promptId), JSON.stringify(recovery))
}

interface Transfer {
  readonly chatId: string
  readonly userId: string
  readonly fromDeviceId: string
  readonly deviceId: string
  readonly cwd?: string | undefined
  readonly sourceRemoved: boolean
}

export const transferChat = async (tx: CloudQueries, cipher: ChatCipher, move: Transfer) => {
  const { chatId, userId, deviceId } = move
  const [chat] = await tx
    .select()
    .from(schema.cloudChat)
    .where(eq(schema.cloudChat.chatId, chatId))
    .for("update")
  if (!chat || chat.userId !== userId) throw new SandboxFailure(404, "No such chat")
  if (chat.deviceId !== move.fromDeviceId || deviceId === move.fromDeviceId)
    throw new SandboxFailure(409, "The chat is already on a different machine")
  const values = await savedValues(chat, cipher)
  if (!values.runnerStart) throw new SandboxFailure(409, "This chat has no saved launch settings")
  const runnerStart = {
    ...values.runnerStart,
    commandId: crypto.randomUUID(),
    cwd: move.cwd ?? values.runnerStart.cwd
  }
  const sealedValues = await cipher.seal(
    chatAddress(chatId, "values"),
    JSON.stringify({ ...values, runnerStart })
  )
  const state = { turnLive: chat.turnLive, livePromptId: chat.livePromptId }
  const interrupted = state.turnLive || state.livePromptId !== null
  if (interrupted && !move.sourceRemoved)
    throw new SandboxFailure(409, "Stop the active turn before moving this chat")
  await tx
    .update(schema.cloudChat)
    .set({ deviceId, sealedValues, updatedAt: Date.now() })
    .where(eq(schema.cloudChat.chatId, chatId))
  const rows = postgresChatRows(tx, cipher, { ...chat, sealedValues })
  if (interrupted) {
    await applyRuntimeEvent(
      {
        store: cloudChatStore(tx, rows, state, chat.deviceId),
        serverId: chat.deviceId,
        sessionId: chatId,
        platform: noPlatformWork
      },
      {
        kind: "session.updated",
        subjectId: chatId,
        payload: { turnState: "ended", stopReason: "end_turn", stopKind: "interrupted" }
      }
    )
  }
  const command = await Effect.runPromise(dispatchNextPrompt(tx, cipher, rows, state, deviceId))
  await Effect.runPromise(renderTouchedItems(tx, cipher, rows))
  await tx.update(schema.cloudChat).set(state).where(eq(schema.cloudChat.chatId, chatId))
  const revision = rows.revision()
  return {
    interrupted,
    command,
    revision,
    chat: { ...chat, ...state, deviceId, revision, sealedValues }
  }
}
