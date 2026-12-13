import { randomUUID } from "node:crypto"

import type {
  AgentRef,
  AttachmentRef,
  MessagePhase,
  PromptAttribution,
  TranscriptBodyResource
} from "@codevisor/api"
import { MessagePhase as MessagePhaseSchema } from "@codevisor/api"
import { Effect, Schema } from "effect"

import type { ChatEntryRow, ChatItemRow, ChatRole, ChatRows } from "./chat-rows.js"
import { numberField, parseJsonRecord, stringField } from "./event-payloads.js"
import { serializeAttribution } from "./prompt-attribution.js"
import {
  appendTranscriptText,
  readTranscriptText,
  transcriptTextResource
} from "./transcript-text.js"

const isMessagePhase = Schema.is(MessagePhaseSchema)

const previewLimit = 24_000

export const serializeAttachments = (
  attachments: ReadonlyArray<AttachmentRef> | undefined
): string | null =>
  attachments === undefined || attachments.length === 0 ? null : JSON.stringify(attachments)

export interface CreateChatItemOptions {
  readonly id?: string
  readonly position?: number
  readonly text?: string
  readonly messageId?: string
  readonly planDocument?: string
  readonly status: "streaming" | "complete" | "failed"
  readonly turnId?: string
  readonly startedAt?: string
  readonly completedAt?: string
  readonly stopReason?: string
  readonly stopDetail?: string
  readonly retryable?: boolean
  readonly attachments?: ReadonlyArray<AttachmentRef>
  readonly hasDetails?: boolean
  readonly revision?: number
  readonly origin?: "event"
  readonly attribution?: PromptAttribution
  readonly sentByAgent?: AgentRef
}

export const createChatItem = (
  rows: ChatRows,
  role: ChatRole,
  createdAt: string,
  options: CreateChatItemOptions
) =>
  Effect.gen(function* () {
    const state = yield* rows.chatState
    const id = options.id ?? randomUUID()
    const position = options.position ?? state.nextPosition
    yield* rows.insertItem(newItemRow(id, position, role, createdAt, options))
    yield* seedChatItemText(rows, id, options)
    yield* seedChatItemPlan(rows, id, options)
    const current = yield* rows.chatState
    yield* rows.setChatState({
      nextPosition: Math.max(current.nextPosition, position + 1),
      currentItemId:
        role === "assistant" && options.status === "streaming" ? id : current.currentItemId
    })
    return id
  })

const newItemRow = (
  id: string,
  position: number,
  role: ChatRole,
  createdAt: string,
  options: CreateChatItemOptions
): ChatItemRow => ({
  id,
  position,
  role,
  messageId: options.messageId ?? null,
  status: options.status,
  createdAt,
  updatedAt: options.completedAt ?? createdAt,
  turnId: options.turnId ?? null,
  startedAt: options.startedAt ?? null,
  completedAt: options.completedAt ?? null,
  stopReason: options.stopReason ?? null,
  stopDetail: options.stopDetail ?? null,
  stopKind: null,
  retryable: options.retryable === true,
  attachments: serializeAttachments(options.attachments),
  hasDetails: options.hasDetails === true,
  revision: options.revision ?? 1,
  origin: options.origin ?? null,
  attribution: serializeAttribution(options.attribution),
  sentByAgentId: options.sentByAgent?.agentId ?? null,
  sentByAgentMachineId: options.sentByAgent?.machineId ?? null,
  planProposedAt: null,
  planResumedAt: null
})

const seedChatItemText = (rows: ChatRows, id: string, options: CreateChatItemOptions) =>
  Effect.gen(function* () {
    if (options.text === undefined) return
    const migrated = yield* rows.transcriptStateMigrated
    yield* rows.putPart(id, "text", migrated ? options.text.slice(0, previewLimit) : options.text)
    yield* seedStandaloneText(rows, id, options.text, options.messageId)
  })

const seedChatItemPlan = (rows: ChatRows, id: string, options: CreateChatItemOptions) =>
  Effect.gen(function* () {
    if (options.planDocument === undefined) return
    const migrated = yield* rows.transcriptStateMigrated
    const plan = options.planDocument
    yield* rows.putPart(id, "plan", migrated ? plan.slice(0, previewLimit) : plan)
    yield* rows.insertEntry(
      emptyEntry(id, "plan", 1, "plan", JSON.stringify({ sessionUpdate: "plan_document" }))
    )
    yield* appendTranscriptText(rows, id, "plan", plan, true)
  })

const emptyEntry = (
  itemId: string,
  key: string,
  position: number,
  category: string,
  payload: string
): ChatEntryRow => ({
  itemId,
  key,
  position,
  revision: 0,
  parentId: "",
  category,
  phase: null,
  textLength: 0,
  payload
})

export const seedStandaloneText = (
  rows: ChatRows,
  itemId: string,
  text: string,
  messageId?: string
) =>
  Effect.gen(function* () {
    if (text.length === 0) return
    const key = messageId === undefined ? "imported-text" : `message::${messageId}`
    const payload = JSON.stringify({
      sessionUpdate: "agent_message_chunk",
      messageId: messageId ?? key,
      generation: 0
    })
    const inserted = yield* rows.insertEntry(emptyEntry(itemId, key, 0, "text", payload))
    if (inserted) yield* appendTranscriptText(rows, itemId, key, text)
  })

export const chatRouteForId = (rows: ChatRows, kind: string, id: string | undefined) =>
  id === undefined ? Effect.succeed(undefined) : rows.route(`${kind}:${id}`)

export const ensureAssistantChatItem = (rows: ChatRows, createdAt: string, turnId?: string) =>
  Effect.gen(function* () {
    if (turnId !== undefined) {
      const routed = yield* rows.route(`turn:${turnId}`)
      if (routed !== undefined) return routed
    }
    const current = (yield* rows.chatState).currentItemId
    if (current !== null) {
      if (turnId !== undefined && (yield* bindTurnToChatItem(rows, current, turnId))) {
        yield* rows.setRoute(`turn:${turnId}`, current)
      }
      return current
    }
    const id = yield* createChatItem(rows, "assistant", createdAt, {
      status: "streaming",
      ...(turnId === undefined ? {} : { turnId })
    })
    if (turnId !== undefined) yield* rows.setRoute(`turn:${turnId}`, id)
    return id
  })

const bindTurnToChatItem = (rows: ChatRows, itemId: string, turnId: string) =>
  Effect.gen(function* () {
    const item = yield* rows.item(itemId)
    if (item === undefined || item.turnId !== null) return false
    yield* rows.putItem({ ...item, turnId })
    return true
  })

export interface AssistantSummary {
  readonly text: string
  readonly planDocument?: string
  readonly messageId?: string
  readonly phase?: MessagePhase
  readonly textGeneration?: number
  readonly textRevision?: number
  readonly textPosition?: number
  readonly textResource?: TranscriptBodyResource | undefined
  readonly planResource?: TranscriptBodyResource | undefined
}

export const chatAssistantSummary = (rows: ChatRows, itemId: string) =>
  Effect.gen(function* () {
    const row = yield* latestAnswerEntry(rows, itemId)
    let text = ""
    let metadata = {}
    if (row !== undefined) {
      text = yield* readTranscriptText(rows, itemId, row.key, previewLimit)
      metadata = yield* answerMetadata(rows, itemId, row)
    }
    let plan = {}
    if ((yield* rows.entry(itemId, "plan")) !== undefined) {
      plan = {
        planResource: yield* transcriptTextResource(rows, itemId, "plan"),
        planDocument: yield* readTranscriptText(rows, itemId, "plan", previewLimit)
      }
    }
    const summary: AssistantSummary = {
      text,
      ...plan,
      ...metadata,
      ...(isMessagePhase(row?.phase) ? { phase: row.phase } : {})
    }
    return summary
  })

const answerMetadata = (rows: ChatRows, itemId: string, row: ChatEntryRow) =>
  Effect.gen(function* () {
    const payload = parseJsonRecord(row.payload)
    return {
      textResource: yield* transcriptTextResource(rows, itemId, row.key),
      messageId: stringField(payload, "messageId") ?? row.key,
      textGeneration: numberField(payload, "generation") ?? 0,
      textRevision: row.revision,
      textPosition: row.position
    }
  })

const isCommentary = (entry: ChatEntryRow): boolean => (entry.phase ?? "") === "commentary"

const latestAnswerEntry = (rows: ChatRows, itemId: string) =>
  Effect.gen(function* () {
    const entries = (yield* rows.textEntries(itemId, "")).filter((entry) => entry.textLength > 0)
    let streaming = false
    if (entries.some(isCommentary)) streaming = (yield* rows.item(itemId))?.status === "streaming"
    return entries
      .filter((entry) => !isCommentary(entry) || !streaming)
      .toSorted(
        (left, right) =>
          Number(isCommentary(left)) - Number(isCommentary(right)) || right.position - left.position
      )[0]
  })

export const finishAssistantChatItem = (
  rows: ChatRows,
  itemId: string,
  completedAt: string,
  stop: {
    readonly stopReason?: string | undefined
    readonly stopDetail?: string | undefined
    readonly stopKind?: string | undefined
    readonly retryable?: boolean
    readonly failed?: boolean
  } = {}
) =>
  Effect.gen(function* () {
    const item = yield* rows.item(itemId)
    if (item !== undefined) {
      yield* rows.putItem({
        ...item,
        status: stop.failed === true ? "failed" : "complete",
        completedAt:
          item.status === "complete" && item.completedAt !== null ? item.completedAt : completedAt,
        updatedAt: completedAt,
        stopReason: stop.stopReason ?? item.stopReason,
        stopDetail: stop.stopDetail ?? item.stopDetail,
        stopKind: stop.stopKind ?? item.stopKind,
        retryable: stop.retryable === true,
        revision: item.revision + 1
      })
    }
    const summary = yield* chatAssistantSummary(rows, itemId)
    yield* rows.putPart(itemId, "text", summary.text)
    if (summary.planDocument !== undefined) {
      yield* rows.putPart(itemId, "plan", summary.planDocument)
    }
  })
