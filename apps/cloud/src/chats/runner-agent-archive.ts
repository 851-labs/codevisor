import type { ArchivedAgent } from "@codevisor/api"
import { applyRuntimeEvent, noPlatformWork } from "@codevisor/chat-core"
import type { CloudQueries } from "@codevisor/cloud-db"
import { cloudChat, cloudChatPrompt } from "@codevisor/cloud-db/schema"
import { and, eq, ne } from "drizzle-orm"
import { Effect } from "effect"

import { SandboxFailure } from "../sandboxes/errors.js"
import { renderTouchedItems } from "./chat-render.js"
import { cloudChatStore } from "./cloud-chat-store.js"
import type { LoadedSession } from "./machine-session.js"
import { postgresChatRows, type PostgresChatRows } from "./postgres-chat-rows.js"

export const assertOpenAgent = (session: { readonly isArchived?: boolean | undefined }) => {
  if (session.isArchived) throw new SandboxFailure(409, "This agent is archived.")
}

export const archiveChild = async (
  tx: CloudQueries,
  child: LoadedSession
): Promise<ArchivedAgent> => {
  const { chat, session, cipher } = child
  const agentId = chat.chatId
  if (session.isArchived) return { agentId, archived: true }

  await tx
    .delete(cloudChatPrompt)
    .where(and(eq(cloudChatPrompt.chatId, agentId), ne(cloudChatPrompt.state, "sent")))
  const rows = postgresChatRows(tx, cipher, chat)
  if (chat.turnLive || chat.livePromptId) await endTurn(tx, child, rows)
  await Effect.runPromise(rows.archive(session))
  await Effect.runPromise(renderTouchedItems(tx, cipher, rows))
  await tx
    .update(cloudChat)
    .set({
      turnLive: false,
      livePromptId: null,
      attention: null,
      attentionSettleAt: null
    })
    .where(eq(cloudChat.chatId, agentId))
  return { agentId, archived: true }
}

const endTurn = async (
  tx: CloudQueries,
  { chat, cipher }: LoadedSession,
  rows: PostgresChatRows
) => {
  const state = { turnLive: chat.turnLive, livePromptId: chat.livePromptId }
  await applyRuntimeEvent(
    {
      store: cloudChatStore(tx, rows, state, chat.deviceId, cipher),
      serverId: chat.deviceId,
      sessionId: chat.chatId,
      platform: noPlatformWork
    },
    {
      kind: "session.updated",
      subjectId: chat.chatId,
      payload: { turnState: "ended", stopReason: "cancelled" }
    }
  )
}
