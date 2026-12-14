import type { SessionUsage, TranscriptItem } from "@codevisor/api"
import {
  endsTurn,
  jsonRecord,
  projectChatAttention,
  projectChatEvent,
  readTranscriptText,
  renderChatItem,
  startsTurn,
  type ChatEventRow,
  type ChatRows,
  type ChatUsage
} from "@codevisor/chat-store"
import { Effect } from "effect"

import type { ChatStore, ChatWrites } from "./chat-writes.js"

export interface RowsStoreHooks {
  readonly turnStarted: Effect.Effect<void>
  readonly turnEnded: Effect.Effect<void>
}

const noHooks: RowsStoreHooks = { turnStarted: Effect.void, turnEnded: Effect.void }

export const sessionUsageOf = (usage: ChatUsage): SessionUsage => ({
  ...(usage.used === null ? {} : { used: usage.used }),
  ...(usage.size === null ? {} : { size: usage.size }),
  ...(usage.inputTokens === null ? {} : { inputTokens: usage.inputTokens }),
  ...(usage.cachedInputTokens === null ? {} : { cachedInputTokens: usage.cachedInputTokens }),
  ...(usage.outputTokens === null ? {} : { outputTokens: usage.outputTokens }),
  ...(usage.reasoningOutputTokens === null
    ? {}
    : { reasoningOutputTokens: usage.reasoningOutputTokens }),
  ...(usage.totalTokens === null ? {} : { totalTokens: usage.totalTokens }),
  ...(usage.costAmount === null ? {} : { costAmount: usage.costAmount }),
  ...(usage.costCurrency === null ? {} : { costCurrency: usage.costCurrency }),
  ...(usage.costKind === "reported" || usage.costKind === "estimated"
    ? { costKind: usage.costKind }
    : {})
})

const recentTranscript = (rows: ChatRows, limit: number) =>
  Effect.gen(function* () {
    const rendered: Array<TranscriptItem> = []
    for (const itemId of yield* rows.recentItemIds(limit * 2)) {
      const next = yield* renderChatItem(rows, itemId, undefined)
      if (next?.renderable === true) rendered.push(next.item)
      if (rendered.length === limit) break
    }
    return rendered.toReversed()
  })

const rowsWrites = (rows: ChatRows, serverId: string, hooks: RowsStoreHooks): ChatWrites => ({
  append: (kind, payload) =>
    Effect.gen(function* () {
      const record = jsonRecord(payload) ?? {}
      const event: ChatEventRow = {
        session_id: rows.chatId,
        revision: yield* rows.nextRevision,
        global_event_id: null,
        server_id: typeof record.serverId === "string" ? record.serverId : serverId,
        kind,
        created_at: new Date().toISOString(),
        payload: JSON.stringify(payload),
        chat_item_id: null
      }
      yield* rows.insertEvent(event)
      const itemId = yield* projectChatEvent(rows, event)
      yield* projectChatAttention(rows, event, itemId)
      if (startsTurn(kind, record)) yield* hooks.turnStarted
      if (endsTurn(kind, record)) yield* hooks.turnEnded
    }),
  recentTranscript: (limit) => recentTranscript(rows, limit),
  fileMetadata: () => Effect.succeed(undefined),
  openAssistantTexts: Effect.succeed([]),
  markTextCapturesPending: () => Effect.void,
  assistantText: (itemId, entryKey) => readTranscriptText(rows, itemId, entryKey),
  titleFromHarness: (title) =>
    Effect.as(
      rows.saveSessionState(
        "session_info_update",
        0,
        JSON.stringify({ sessionUpdate: "session_info_update", title })
      ),
      undefined
    ),
  usage: Effect.map(rows.usage, sessionUsageOf),
  visiblePromptQueue: Effect.succeed([]),
  releaseSteeredPrompts: () => Effect.void,
  takeSteeredPrompt: () => Effect.succeed(undefined),
  completePrompt: () => Effect.void
})

export const rowsChatStore = (
  rows: ChatRows,
  serverId: string,
  hooks: RowsStoreHooks = noHooks
): ChatStore => ({
  openAssistantTexts: Effect.succeed([]),
  together: (write, alsoWrite) =>
    Effect.runPromise(
      Effect.tap(write(rowsWrites(rows, serverId, hooks)), () => alsoWrite ?? Effect.void)
    )
})
