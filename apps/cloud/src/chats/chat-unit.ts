import type { RunnerChatStartCommand, SessionSummary } from "@codevisor/api"
import type {
  ChatBodyField,
  ChatEntryRow,
  ChatEventRow,
  ChatItemRow,
  ChatState,
  ChatTextChunk,
  ChatUsage
} from "@codevisor/chat-store"

import type { ChatAttention } from "./chat-attention.js"

export const pairKey = (left: string, right: string): string => `${left}\u0000${right}`

export const splitKey = (key: string): [string, string] => {
  const [left = "", right = ""] = key.split("\u0000")
  return [left, right]
}

export const splitBodyKey = (key: string): [string, string, string] => {
  const [entry, field] = splitKey(key)
  const [itemId, entryKey] = splitKey(entry.replaceAll("\u0001", "\u0000"))
  return [itemId, entryKey, field]
}

export interface ChatValues {
  readonly session?: SessionSummary
  readonly titleIsUserSet?: boolean
  readonly runnerStart?: typeof RunnerChatStartCommand.Type
  readonly values: Readonly<Record<string, string | null>>
  readonly usage: ChatUsage
}

export interface PendingBody {
  readonly field: ChatBodyField
  readonly chunks: ReadonlyArray<string>
}

export class ChatUnit {
  state: ChatState
  revision: number
  values: ChatValues | undefined
  valuesDirty = false
  stateDirty = false

  readonly items = new Map<string, ChatItemRow | null>()
  readonly dirtyItems = new Set<string>()
  readonly parts = new Map<string, string | null>()
  readonly partRevisions = new Map<string, number>()
  readonly dirtyParts = new Map<string, string>()
  readonly routes = new Map<string, string | null>()
  readonly dirtyRoutes = new Set<string>()
  readonly entries = new Map<string, ChatEntryRow | null>()
  readonly dirtyEntries = new Set<string>()
  readonly deletedEntries = new Set<string>()
  readonly heads = new Map<string, string | null>()
  readonly dirtyHeads = new Set<string>()
  readonly deletedHeads = new Set<string>()
  readonly lastChunks = new Map<string, ChatTextChunk | null>()
  readonly pendingChunks = new Map<string, Map<number, ChatTextChunk>>()
  readonly clearedChunks = new Set<string>()
  readonly pendingBodies = new Map<string, PendingBody>()
  readonly deletedBodies = new Set<string>()
  readonly sessionStates = new Map<string, { revision: number; payload: string } | null>()
  readonly dirtySessionStates = new Set<string>()
  readonly events: Array<ChatEventRow> = []
  readonly receipts = new Map<string, number>()
  readonly touched = new Set<string>()
  readonly dirtyReceipts = new Set<string>()

  attention: ChatAttention

  constructor(state: ChatState, revision: number, attention: ChatAttention) {
    this.state = state
    this.revision = revision
    this.attention = attention
  }

  get pending(): boolean {
    return (
      this.stateDirty ||
      this.valuesDirty ||
      this.dirtyItems.size > 0 ||
      this.dirtyParts.size > 0 ||
      this.dirtyRoutes.size > 0 ||
      this.dirtyEntries.size > 0 ||
      this.deletedEntries.size > 0 ||
      this.dirtyHeads.size > 0 ||
      this.deletedHeads.size > 0 ||
      this.pendingChunks.size > 0 ||
      this.clearedChunks.size > 0 ||
      this.pendingBodies.size > 0 ||
      this.deletedBodies.size > 0 ||
      this.dirtySessionStates.size > 0 ||
      this.dirtyReceipts.size > 0 ||
      this.events.length > 0
    )
  }

  noteTouched(): void {
    for (const id of this.dirtyItems) this.touched.add(id)
    for (const key of [...this.dirtyParts.keys(), ...this.dirtyEntries, ...this.deletedEntries]) {
      this.touched.add(splitKey(key)[0])
    }
    for (const key of [...this.pendingChunks.keys(), ...this.clearedChunks]) {
      this.touched.add(splitKey(key)[0])
    }
    for (const key of [...this.pendingBodies.keys(), ...this.deletedBodies]) {
      this.touched.add(splitKey(key)[0].split("\u0001")[0] ?? "")
    }
  }

  flushed(): void {
    this.stateDirty = false
    this.valuesDirty = false
    this.dirtyItems.clear()
    this.dirtyParts.clear()
    this.dirtyRoutes.clear()
    this.dirtyEntries.clear()
    this.deletedEntries.clear()
    this.dirtyHeads.clear()
    this.deletedHeads.clear()
    this.pendingChunks.clear()
    this.clearedChunks.clear()
    this.pendingBodies.clear()
    this.deletedBodies.clear()
    this.dirtySessionStates.clear()
    this.dirtyReceipts.clear()
    this.events.length = 0
  }
}
