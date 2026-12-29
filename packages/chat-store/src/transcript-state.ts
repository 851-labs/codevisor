import { Effect } from "effect"

import type { ChatEntryRow, ChatEventRow, ChatRows } from "./chat-rows.js"
import { jsonRecord, payloadMarkdown, payloadText, type JsonRecord } from "./event-payloads.js"
import { parseJsonObject } from "./json-column.js"
import { appendTranscriptText } from "./transcript-text.js"

const blockSize = 8192

export const utf8Length = (text: string): number => {
  let bytes = 0
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4
        index++
      } else bytes += 3
    } else bytes += 3
  }
  return bytes
}

export const mergeTranscriptFields = (
  rows: ChatRows,
  itemId: string,
  key: string,
  revision: number,
  previous: JsonRecord,
  changes: JsonRecord
) =>
  Effect.gen(function* () {
    const payload = { ...previous }
    let inlineBytes = 0
    for (const [field, value] of Object.entries(changes)) {
      if (value === undefined) continue
      const encoded = typeof value === "string" ? value : JSON.stringify(value)
      const bytes = utf8Length(encoded)
      yield* rows.deleteBodyField(itemId, key, field)
      if (bytes <= 16 * 1024 && (inlineBytes + bytes <= 32 * 1024 || bytes < 512)) {
        payload[field] = value
        inlineBytes += bytes
        continue
      }
      const encoding = typeof value === "string" ? ("text" as const) : ("json" as const)
      yield* rows.putBodyField(
        itemId,
        key,
        { field, revision, encoding, sizeBytes: bytes },
        bodyChunks(encoded)
      )
      payload[field] = {
        transcriptBodyField: field,
        ...(typeof value === "string" ? { preview: value.slice(0, 512) } : {})
      }
    }
    return payload
  })

const bodyChunks = (encoded: string): ReadonlyArray<string> => {
  const chunks: Array<string> = []
  let offset = 0
  while (offset < encoded.length) {
    let end = Math.min(encoded.length, offset + blockSize)
    const last = encoded.charCodeAt(end - 1)
    if (end < encoded.length && last >= 0xd800 && last <= 0xdbff) end -= 1
    chunks.push(encoded.slice(offset, end))
    offset = end
  }
  return chunks
}

const save = (
  rows: ChatRows,
  event: ChatEventRow,
  itemId: string,
  key: string,
  category: string,
  parent: string,
  payload: JsonRecord
) =>
  Effect.gen(function* () {
    const existing = yield* rows.entry(itemId, key)
    const phase = typeof payload.phase === "string" ? payload.phase : null
    const row: ChatEntryRow =
      existing === undefined
        ? {
            itemId,
            key,
            position: event.revision,
            revision: event.revision,
            parentId: parent,
            category,
            phase,
            textLength: 0,
            payload: JSON.stringify(payload)
          }
        : {
            ...existing,
            revision: event.revision,
            phase: phase ?? existing.phase,
            payload: JSON.stringify(payload)
          }
    yield* rows.putEntry(row)
    const changes = Object.fromEntries(
      Object.entries(payload).filter(
        ([, value]) =>
          value !== undefined &&
          !(typeof value === "object" && value !== null && "transcriptBodyField" in value)
      )
    )
    if (utf8Length(JSON.stringify(changes)) > 32 * 1024) {
      const compact = yield* mergeTranscriptFields(
        rows,
        itemId,
        key,
        event.revision,
        payload,
        changes
      )
      const saved = yield* rows.entry(itemId, key)
      if (saved !== undefined) yield* rows.putEntry({ ...saved, payload: JSON.stringify(compact) })
    }
  })

const updateSessionState = (rows: ChatRows, event: ChatEventRow, payload: JsonRecord) =>
  Effect.gen(function* () {
    const last = yield* rows.sessionValue("lastEventAt")
    if (last === null || last < event.created_at) {
      yield* rows.setSessionValue("lastEventAt", event.created_at)
    }
    if (
      event.kind === "session.updated" &&
      (payload.goalCleared === true || jsonRecord(payload.goal) !== undefined)
    ) {
      yield* rows.setSessionValue(
        "goalState",
        payload.goalCleared === true ? null : JSON.stringify(payload.goal)
      )
    }
    if (event.kind === "session.updated" && Array.isArray(payload.configOptions)) {
      yield* rows.saveSessionState(
        "config_option_update",
        event.revision,
        JSON.stringify({
          sessionUpdate: "config_option_update",
          configOptions: payload.configOptions
        })
      )
    }
  })

const mergeSessionMetadata = (
  rows: ChatRows,
  event: ChatEventRow,
  payload: JsonRecord,
  update: string | undefined
) =>
  Effect.gen(function* () {
    const key = update ?? event.kind
    const old = yield* rows.sessionState(key)
    yield* rows.saveSessionState(
      key,
      event.revision,
      JSON.stringify({ ...(old === undefined ? {} : JSON.parse(old)), ...payload })
    )
  })

const projectTranscriptText = (
  rows: ChatRows,
  event: ChatEventRow,
  itemId: string,
  payload: JsonRecord,
  update: string | undefined,
  parent: string,
  messageId: string | undefined
) =>
  Effect.gen(function* () {
    const key = yield* resolveTranscriptTextKey(rows, event, itemId, parent, messageId, update)
    const prior = (yield* rows.entry(itemId, key))?.payload
    const final = update === "assistant_message_finalized"
    const metadata = textMetadata(prior, payload, parent, messageId, final)
    yield* save(rows, event, itemId, key, "text", parent, metadata)
    yield* appendTranscriptText(
      rows,
      itemId,
      key,
      (final ? payloadMarkdown(payload) : payloadText(payload)) ?? "",
      final
    )
    yield* rows.setHead(itemId, parent, key)
  })

const resolveTranscriptTextKey = (
  rows: ChatRows,
  event: ChatEventRow,
  itemId: string,
  parent: string,
  messageId: string | undefined,
  update: string | undefined
) =>
  Effect.gen(function* () {
    const head = yield* rows.head(itemId, parent)
    if (messageId !== undefined) return `message:${parent}:${messageId}`
    if (update === "assistant_message_finalized") {
      const priorAnswer = yield* rows.latestTextEntryKey(itemId, parent)
      if (priorAnswer !== undefined) return priorAnswer
    }
    return head?.startsWith("text:") === true ? head : `text:${event.revision}`
  })

const textMetadata = (
  prior: string | undefined,
  payload: JsonRecord,
  parent: string,
  messageId: string | undefined,
  final: boolean
): JsonRecord => {
  const previousMetadata = prior === undefined ? {} : parseJsonObject(prior)
  return {
    ...previousMetadata,
    generation: Number(previousMetadata.generation ?? 0) + (final ? 1 : 0),
    sessionUpdate: "agent_message_chunk",
    ...(messageId === undefined ? {} : { messageId }),
    ...(parent === "" ? {} : { parentToolCallId: parent }),
    ...(payload.phase === undefined ? {} : { phase: payload.phase }),
    ...(final ? { phase: "final", attachments: payload.attachments } : {})
  }
}

const rewriteTranscriptText = (
  rows: ChatRows,
  event: ChatEventRow,
  itemId: string | undefined,
  payload: JsonRecord
) =>
  Effect.gen(function* () {
    const { entryKey, markdown } = payload
    if (itemId === undefined || typeof entryKey !== "string" || typeof markdown !== "string") return
    const prior = yield* rows.entry(itemId, entryKey)
    if (prior === undefined) return
    const metadata = parseJsonObject(prior.payload)
    const parent = typeof metadata.parentToolCallId === "string" ? metadata.parentToolCallId : ""
    const generation = Number(metadata.generation) + 1
    yield* save(rows, event, itemId, entryKey, "text", parent, { ...metadata, generation })
    yield* appendTranscriptText(rows, itemId, entryKey, markdown, true)
  })

const mergeTranscriptTool = (
  rows: ChatRows,
  event: ChatEventRow,
  itemId: string,
  payload: JsonRecord,
  parent: string
) =>
  Effect.gen(function* () {
    if (typeof payload.toolCallId !== "string") return
    const key = `tool:${payload.toolCallId}`
    const previous = (yield* rows.entry(itemId, key))?.payload
    if (previous === undefined) yield* save(rows, event, itemId, key, "tool", parent, {})
    const merged = yield* mergeTranscriptFields(
      rows,
      itemId,
      key,
      event.revision,
      previous === undefined ? {} : JSON.parse(previous),
      { ...payload, sessionUpdate: "tool_call" }
    )
    yield* save(rows, event, itemId, key, "tool", parent, merged)
  })

const projectCompaction = (
  rows: ChatRows,
  event: ChatEventRow,
  itemId: string,
  payload: JsonRecord,
  parent: string
) =>
  Effect.gen(function* () {
    const id = typeof payload.compactionId === "string" ? payload.compactionId : "current"
    const key = `compaction:${id}`
    if (payload.status === "failed") {
      yield* rows.deleteEntry(itemId, key)
      return
    }
    const previous = (yield* rows.entry(itemId, key))?.payload
    yield* save(rows, event, itemId, key, "compaction", parent, {
      ...(previous === undefined ? {} : JSON.parse(previous)),
      ...payload
    })
  })

export const projectTranscriptState = (
  rows: ChatRows,
  event: ChatEventRow,
  itemId: string | undefined,
  payload: JsonRecord
) =>
  Effect.gen(function* () {
    yield* updateSessionState(rows, event, payload)
    const update = typeof payload.sessionUpdate === "string" ? payload.sessionUpdate : undefined
    if (update === "assistant_text_rewritten") {
      yield* rewriteTranscriptText(rows, event, itemId, payload)
      return
    }
    if (itemId === undefined) {
      yield* mergeSessionMetadata(rows, event, payload, update)
      return
    }
    if (event.kind !== "session.output") return
    const parent = typeof payload.parentToolCallId === "string" ? payload.parentToolCallId : ""
    const messageId = typeof payload.messageId === "string" ? payload.messageId : undefined
    const isText =
      update === "agent_message_chunk" ||
      (payload.role === "assistant" && typeof payload.text === "string")
    if (isText || update === "assistant_message_finalized") {
      if (isText && !payloadText(payload) && messageId === undefined) return
      yield* projectTranscriptText(rows, event, itemId, payload, update, parent, messageId)
      return
    }
    yield* rows.deleteHead(itemId, parent)
    if (update === "agent_thought_chunk") return
    if (update === "tool_call" || update === "tool_call_update") {
      yield* mergeTranscriptTool(rows, event, itemId, payload, parent)
    } else if (update === "plan_document" && typeof payload.markdown === "string") {
      yield* save(rows, event, itemId, "plan", "plan", parent, { ...payload, markdown: undefined })
      yield* appendTranscriptText(rows, itemId, "plan", payload.markdown, true)
    } else if (update === "context_compaction") {
      yield* projectCompaction(rows, event, itemId, payload, parent)
    } else if (update === "question" || update === "question_resolved") {
      const key = `${update}:${String(payload.questionId)}`
      yield* save(rows, event, itemId, key, "question", parent, payload)
    } else if (update === "ios_build") {
      const build = jsonRecord(payload.build)
      if (typeof build?.buildId === "string")
        yield* save(rows, event, itemId, `${update}:${build.buildId}`, update, parent, payload)
    } else if (update === "plugin_setup") {
      yield* save(
        rows,
        event,
        itemId,
        `${update}:${String(payload.setupId)}`,
        update,
        parent,
        payload
      )
    } else if (update !== undefined) {
      yield* save(rows, event, itemId, update, update, parent, payload)
    }
  })
