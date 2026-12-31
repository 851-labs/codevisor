import type { EventKind } from "@codevisor/api"
import type { Effect } from "effect"

import type { AttentionState } from "./attention.js"

export type ChatRole = "user" | "assistant" | "system" | "tool"

export type ChatItemStatus = "streaming" | "complete" | "failed"

export interface ChatItemRow {
  readonly id: string
  readonly position: number
  readonly role: ChatRole
  readonly messageId: string | null
  readonly status: ChatItemStatus
  readonly createdAt: string
  readonly updatedAt: string
  readonly turnId: string | null
  readonly startedAt: string | null
  readonly completedAt: string | null
  readonly stopReason: string | null
  readonly stopDetail: string | null
  readonly stopKind: string | null
  readonly retryable: boolean
  readonly attachments: string | null
  readonly hasDetails: boolean
  readonly revision: number
  readonly origin: string | null
  readonly attribution: string | null
  readonly sentByAgentId: string | null
  readonly sentByAgentMachineId: string | null
  readonly planProposedAt: string | null
  readonly planResumedAt: string | null
}

export interface ChatEntryRow {
  readonly itemId: string
  readonly key: string
  readonly position: number
  readonly revision: number
  readonly parentId: string
  readonly category: string
  readonly phase: string | null
  readonly textLength: number
  readonly payload: string
}

export interface ChatTextChunk {
  readonly position: number
  readonly charOffset: number
  readonly text: string
}

export interface ChatBodyField {
  readonly field: string
  readonly revision: number
  readonly encoding: "text" | "json"
  readonly sizeBytes: number
}

export interface ChatEventRow {
  readonly session_id: string
  readonly revision: number
  readonly global_event_id: number | null
  readonly server_id: string
  readonly kind: EventKind
  readonly created_at: string
  readonly payload: string
  readonly chat_item_id: string | null
}

export interface ChatState {
  readonly nextPosition: number
  readonly currentItemId: string | null
}

export interface ChatUsage {
  readonly used: number | null
  readonly size: number | null
  readonly inputTokens: number | null
  readonly cachedInputTokens: number | null
  readonly outputTokens: number | null
  readonly reasoningOutputTokens: number | null
  readonly totalTokens: number | null
  readonly costAmount: number | null
  readonly costCurrency: string | null
  readonly costKind: string | null
}

type Op<A = void> = Effect.Effect<A>

export type AnswerKind = "answer" | "commentary"

export const cardCategories = ["question", "ios_build", "plugin_setup", "compaction"] as const

export type CardCategory = (typeof cardCategories)[number] | "tool"

export interface ChatRows {
  readonly chatId: string

  readonly chatState: Op<ChatState>
  readonly setChatState: (state: ChatState) => Op

  readonly item: (id: string) => Op<ChatItemRow | undefined>
  readonly insertItem: (row: ChatItemRow) => Op<boolean>
  readonly putItem: (row: ChatItemRow) => Op
  readonly latestStreamingAssistant: Op<string | undefined>
  readonly recentItemIds: (limit: number) => Op<ReadonlyArray<string>>
  readonly userItemForMessage: (messageId: string) => Op<string | undefined>

  readonly part: (itemId: string, kind: "text" | "plan") => Op<string | undefined>
  readonly putPart: (itemId: string, kind: "text" | "plan", text: string) => Op

  readonly route: (key: string) => Op<string | undefined>
  readonly setRoute: (key: string, itemId: string) => Op
  readonly moveTurnRoutes: (fromItemId: string, toItemId: string) => Op

  readonly entry: (itemId: string, key: string) => Op<ChatEntryRow | undefined>
  readonly insertEntry: (row: ChatEntryRow) => Op<boolean>
  readonly putEntry: (row: ChatEntryRow) => Op
  readonly deleteEntry: (itemId: string, key: string) => Op
  readonly latestTextEntryKey: (itemId: string, parentId: string) => Op<string | undefined>
  readonly latestAnswerKey: (itemId: string, kind: AnswerKind) => Op<string | undefined>
  readonly cardEntries: (itemId: string) => Op<ReadonlyArray<ChatEntryRow>>
  readonly entryCount: (itemId: string) => Op<number>
  readonly firstEntryKey: (itemId: string, category: string) => Op<string | undefined>

  readonly head: (itemId: string, parentId: string) => Op<string | undefined>
  readonly setHead: (itemId: string, parentId: string, key: string) => Op
  readonly deleteHead: (itemId: string, parentId: string) => Op

  readonly lastTextChunk: (itemId: string, key: string) => Op<ChatTextChunk | undefined>
  readonly putTextChunk: (itemId: string, key: string, chunk: ChatTextChunk) => Op
  readonly deleteTextChunks: (itemId: string, key: string) => Op
  readonly textChunks: (
    itemId: string,
    key: string,
    from: number,
    limit: number
  ) => Op<ReadonlyArray<ChatTextChunk>>

  readonly bodyFields: (itemId: string, key: string) => Op<ReadonlyArray<ChatBodyField>>
  readonly deleteBodyField: (itemId: string, key: string, field: string) => Op
  readonly putBodyField: (
    itemId: string,
    key: string,
    field: ChatBodyField,
    chunks: ReadonlyArray<string>
  ) => Op

  readonly sessionValue: (name: SessionValue) => Op<string | null>
  readonly setSessionValue: (name: SessionValue, value: string | null) => Op
  readonly usage: Op<ChatUsage>
  readonly addUsage: (usage: ChatUsage) => Op
  readonly sessionState: (key: string) => Op<string | undefined>
  readonly saveSessionState: (key: string, revision: number, payload: string) => Op

  readonly receipt: (journal: string) => Op<number>
  readonly setReceipt: (journal: string, sequence: number) => Op

  readonly attention: Op<AttentionState>
  readonly setAttention: (state: AttentionState, held: boolean) => Op
  readonly hasQueuedPrompts: Op<boolean>
  readonly harnessId: Op<string>

  readonly nextRevision: Op<number>
  readonly insertEvent: (row: ChatEventRow) => Op
  readonly linkEventItem: (revision: number, itemId: string) => Op

  readonly transcriptStateMigrated: Op<boolean>
  readonly onTurnStarted: Op
  readonly onWorkedDetail: (event: ChatEventRow, payload: unknown, itemId: string) => Op
  readonly onTextRewritten: (event: ChatEventRow, payload: unknown, itemId: string) => Op
}

export type SessionValue =
  | "sessionPlan"
  | "pendingQuestion"
  | "backgroundTasks"
  | "goalState"
  | "lastEventAt"
