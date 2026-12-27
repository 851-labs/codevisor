import type { AttachmentRef } from "@codevisor/api"
import { Effect } from "effect"

import {
  chatRouteForId,
  createChatItem,
  ensureAssistantChatItem,
  finishAssistantChatItem,
  serializeAttachments
} from "./chat-items.js"
import type { ChatEventRow, ChatRows } from "./chat-rows.js"
import {
  AttachmentRefs,
  conversationEventPayload,
  hasRenderableWorkedDetail,
  isAttachmentRef,
  isAttachmentRefs,
  jsonRecord,
  type JsonRecord
} from "./event-payloads.js"
import { parseJsonColumn } from "./json-column.js"
import { splitsWorkedSection } from "./transcript-questions.js"

type Conversation = NonNullable<ReturnType<typeof conversationEventPayload>>

const previewLimit = 24_000

const touchItem = (
  rows: ChatRows,
  itemId: string,
  change: (item: NonNullable<Effect.Success<ReturnType<ChatRows["item"]>>>) => object
) =>
  Effect.gen(function* () {
    const item = yield* rows.item(itemId)
    if (item !== undefined) yield* rows.putItem({ ...item, ...change(item) })
  })

const steeredMessageOwner = (
  rows: ChatRows,
  itemId: string,
  messageId: string
): Effect.Effect<string | undefined> =>
  Effect.gen(function* () {
    const earlier = yield* rows.route(`steered:${itemId}`)
    if (earlier === undefined) return undefined
    if ((yield* rows.entry(earlier, `message::${messageId}`)) !== undefined) return earlier
    return yield* steeredMessageOwner(rows, earlier, messageId)
  })

export const assistantMessageOwner = (rows: ChatRows, current: string, messageId: unknown) =>
  Effect.gen(function* () {
    if (typeof messageId !== "string") return current
    return (yield* steeredMessageOwner(rows, current, messageId)) ?? current
  })

const assistantItemForMessage = (rows: ChatRows, createdAt: string, messageId: unknown) =>
  Effect.flatMap(ensureAssistantChatItem(rows, createdAt), (current) =>
    assistantMessageOwner(rows, current, messageId)
  )

const finalizeAssistantMessage = (
  rows: ChatRows,
  event: ChatEventRow,
  payload: JsonRecord,
  markdown: string
) =>
  Effect.gen(function* () {
    const itemId = yield* assistantItemForMessage(rows, event.created_at, payload.messageId)
    yield* rows.putPart(itemId, "text", markdown.slice(0, previewLimit))
    const attachments = isAttachmentRefs(payload.attachments) ? payload.attachments : undefined
    yield* touchItem(rows, itemId, (item) => ({
      attachments: serializeAttachments(attachments),
      messageId: typeof payload.messageId === "string" ? payload.messageId : item.messageId,
      updatedAt: event.created_at,
      revision: item.revision + 1
    }))
    return itemId
  })

const projectUserOrSystemConversation = (
  rows: ChatRows,
  event: ChatEventRow,
  payload: JsonRecord,
  conversation: Conversation
) =>
  Effect.gen(function* () {
    let existingUser: string | undefined
    if (conversation.role === "user" && conversation.messageId !== undefined) {
      existingUser = yield* rows.userItemForMessage(conversation.messageId)
    }
    let steeredItem: string | undefined
    if (existingUser === undefined && conversation.role === "user" && payload.startsTurn !== true) {
      steeredItem = yield* closeAssistantSection(rows, event)
    }
    const itemId =
      existingUser ??
      (yield* createChatItem(rows, conversation.role, conversation.sentAt ?? event.created_at, {
        text: conversation.text,
        ...(conversation.messageId === undefined ? {} : { messageId: conversation.messageId }),
        status: "complete",
        ...(conversation.attachments === undefined
          ? {}
          : { attachments: conversation.attachments }),
        ...(conversation.origin === undefined ? {} : { origin: conversation.origin }),
        ...(conversation.attribution === undefined
          ? {}
          : { attribution: conversation.attribution }),
        ...(conversation.sentByAgent === undefined ? {} : { sentByAgent: conversation.sentByAgent })
      }))
    if (steeredItem !== undefined) {
      yield* continueTurnInNewSection(rows, event, steeredItem)
    } else if (
      existingUser === undefined &&
      conversation.role === "user" &&
      payload.startsTurn === true
    ) {
      const assistant = yield* ensureAssistantChatItem(rows, event.created_at)
      yield* touchItem(rows, assistant, (item) => ({
        startedAt: item.startedAt ?? event.created_at
      }))
    }
    return itemId
  })

const closeAssistantSection = (rows: ChatRows, event: ChatEventRow) =>
  Effect.gen(function* () {
    const current = (yield* rows.chatState).currentItemId
    if (current === null) return undefined
    yield* finishAssistantChatItem(rows, current, event.created_at)
    return current
  })

const continueTurnInNewSection = (rows: ChatRows, event: ChatEventRow, closedItem: string) =>
  Effect.gen(function* () {
    const closed = yield* rows.item(closedItem)
    const turnId = closed?.turnId ?? null
    if (closed !== undefined) yield* rows.putItem({ ...closed, turnId: null })
    const itemId = yield* createChatItem(rows, "assistant", event.created_at, {
      status: "streaming",
      startedAt: event.created_at,
      ...(turnId === null ? {} : { turnId })
    })
    yield* rows.moveTurnRoutes(closedItem, itemId)
    yield* rows.setRoute(`steered:${itemId}`, closedItem)
  })

const projectQuestionSection = (
  rows: ChatRows,
  event: ChatEventRow,
  payload: JsonRecord,
  update: string | undefined,
  itemId: string
) =>
  Effect.gen(function* () {
    if (typeof payload.questionId !== "string" || !splitsWorkedSection(payload)) return
    const isCurrent = (yield* rows.chatState).currentItemId === itemId
    if (update === "question") {
      yield* rows.setRoute(`question:${payload.questionId}`, itemId)
      if (isCurrent) yield* finishAssistantChatItem(rows, itemId, event.created_at)
    } else if (update === "question_resolved" && isCurrent) {
      yield* continueTurnInNewSection(rows, event, itemId)
    }
  })

const projectAssistantIdentity = (
  rows: ChatRows,
  event: ChatEventRow,
  conversation: Conversation
) =>
  Effect.gen(function* () {
    const itemId = yield* assistantItemForMessage(rows, event.created_at, conversation.messageId)
    yield* touchItem(rows, itemId, (item) => ({
      messageId: item.messageId ?? conversation.messageId ?? null,
      updatedAt: event.created_at,
      revision: item.revision + 1
    }))
    return itemId
  })

const projectPlanTiming = (
  rows: ChatRows,
  event: ChatEventRow,
  payload: JsonRecord,
  update: string | undefined,
  itemId: string
) =>
  Effect.gen(function* () {
    if (update === "plan_document" && typeof payload.markdown === "string") {
      yield* rows.putPart(itemId, "plan", payload.markdown.slice(0, previewLimit))
      yield* touchItem(rows, itemId, () => ({
        planProposedAt: event.created_at,
        planResumedAt: null
      }))
    } else if (update === "question_resolved") {
      const item = yield* rows.item(itemId)
      if (item !== undefined && item.planProposedAt !== null && item.planResumedAt === null) {
        yield* rows.putItem({ ...item, planResumedAt: event.created_at })
      }
    }
  })

const appendCompletedImage = (
  rows: ChatRows,
  payload: JsonRecord,
  itemId: string,
  parent: string | undefined
) =>
  Effect.gen(function* () {
    const image =
      payload.kind === "image_generation" && payload.status === "completed"
        ? jsonRecord(jsonRecord(payload.rawOutput)?.attachment)
        : undefined
    if (!isAttachmentRef(image) || parent !== undefined) return
    const item = yield* rows.item(itemId)
    if (item === undefined) return
    const attachments: Array<AttachmentRef> = [...(parseItemAttachments(item.attachments) ?? [])]
    if (!attachments.some((file) => file.fileId === image.fileId)) attachments.push(image)
    yield* rows.putItem({ ...item, attachments: serializeAttachments(attachments) })
  })

export const parseItemAttachments = (
  raw: string | null
): ReadonlyArray<AttachmentRef> | undefined => {
  if (raw === null) return undefined
  const parsed = parseJsonColumn(AttachmentRefs, raw)
  return parsed.length === 0 ? undefined : parsed
}

const projectWorkedDetail = (
  rows: ChatRows,
  event: ChatEventRow,
  payload: JsonRecord,
  update: string | undefined
) =>
  Effect.gen(function* () {
    if (update === "plugin_setup") return yield* projectPluginSetup(rows, event, payload)
    const rendersInAssistantTurn =
      hasRenderableWorkedDetail(payload) ||
      (update === "plan_document" && typeof payload.markdown === "string")
    if (update === undefined || !rendersInAssistantTurn) return undefined
    const parent =
      typeof payload.parentToolCallId === "string" ? payload.parentToolCallId : undefined
    const toolId = typeof payload.toolCallId === "string" ? payload.toolCallId : undefined
    let questionOwner: string | undefined
    if (update === "question_resolved" && typeof payload.questionId === "string") {
      questionOwner = yield* rows.route(`question:${payload.questionId}`)
    }
    const itemId =
      questionOwner ??
      (yield* chatRouteForId(rows, "tool", parent)) ??
      (yield* chatRouteForId(rows, "tool", toolId)) ??
      (yield* assistantItemForMessage(rows, event.created_at, payload.messageId))
    const detailed = hasRenderableWorkedDetail(payload)
    yield* touchItem(rows, itemId, (item) => ({
      hasDetails: item.hasDetails || detailed,
      updatedAt: event.created_at,
      revision: item.revision + 1
    }))
    yield* projectPlanTiming(rows, event, payload, update, itemId)
    if (toolId !== undefined) yield* rows.setRoute(`tool:${toolId}`, itemId)
    yield* appendCompletedImage(rows, payload, itemId, parent)
    yield* rows.onWorkedDetail(event, payload, itemId)
    yield* projectQuestionSection(rows, event, payload, update, itemId)
    return itemId
  })

const projectPluginSetup = (rows: ChatRows, event: ChatEventRow, payload: JsonRecord) =>
  Effect.gen(function* () {
    if (typeof payload.setupId !== "string") return undefined
    const route = `plugin_setup:${payload.setupId}`
    const shownIn = yield* rows.route(route)
    if (shownIn === undefined && payload.state !== "pending") return undefined
    const itemId = shownIn ?? (yield* ensureAssistantChatItem(rows, event.created_at))
    yield* rows.setRoute(route, itemId)
    yield* touchItem(rows, itemId, (item) => ({
      updatedAt: event.created_at,
      revision: item.revision + 1
    }))
    return itemId
  })

const rewrittenTextItem = (rows: ChatRows, event: ChatEventRow, payload: JsonRecord) =>
  Effect.gen(function* () {
    if (typeof payload.itemId !== "string") return undefined
    const item = yield* rows.item(payload.itemId)
    if (item === undefined) return undefined
    yield* rows.onTextRewritten(event, payload, item.id)
    return item.id
  })

export const projectChatOutput = (
  rows: ChatRows,
  event: ChatEventRow,
  payload: JsonRecord
): Effect.Effect<string | undefined> => {
  const update = typeof payload.sessionUpdate === "string" ? payload.sessionUpdate : undefined
  if (update === "assistant_message_finalized" && typeof payload.markdown === "string") {
    return finalizeAssistantMessage(rows, event, payload, payload.markdown)
  }
  if (update === "assistant_text_rewritten") return rewrittenTextItem(rows, event, payload)
  const conversation = conversationEventPayload(payload)
  if (conversation?.role === "user" || conversation?.role === "system") {
    return projectUserOrSystemConversation(rows, event, payload, conversation)
  }
  if (conversation?.role === "assistant") {
    return projectAssistantIdentity(rows, event, conversation)
  }
  return projectWorkedDetail(rows, event, payload, update)
}
