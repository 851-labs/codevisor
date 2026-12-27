import type { TranscriptBodyResource, TranscriptItemDetails } from "@codevisor/api"
import { Encoding, Result, Schema } from "effect"

import type { ChatEntryRow } from "./chat-rows.js"
import type { JsonRecord } from "./event-payloads.js"
import { parseJsonObject } from "./json-column.js"
import { utf8Length } from "./transcript-state.js"

export const detailPageLimit = 32
export const detailPreviewLimit = 24_000
const maxPageBytes = 96 * 1024
const parentTitleLimit = 512

const Cursor = Schema.Struct({
  position: Schema.Number,
  key: Schema.String,
  reverse: Schema.optional(Schema.Boolean)
})
export type DetailCursor = typeof Cursor.Type
const isCursor = Schema.is(Cursor)

export interface DetailEntry {
  readonly key: string
  readonly position: number
  readonly revision: number
  readonly payload: JsonRecord
}

type StoredDetail = Pick<
  ChatEntryRow,
  "key" | "position" | "revision" | "category" | "textLength" | "payload"
>

interface DetailContent {
  readonly resource?: TranscriptBodyResource | undefined
  readonly text?: string
  readonly textResource?: TranscriptBodyResource | undefined
}

export const transcriptDetailCursor = (after?: string): DetailCursor | undefined => {
  if (after === undefined) return { position: -1, key: "" }
  if (after === "latest") return { position: Number.MAX_SAFE_INTEGER, key: "", reverse: true }
  const decoded = Encoding.decodeBase64UrlString(after)
  if (Result.isFailure(decoded)) return undefined
  try {
    const cursor: unknown = JSON.parse(decoded.success)
    if (!isCursor(cursor) || !Number.isSafeInteger(cursor.position)) return undefined
    if (cursor.key.includes("\u0000")) return undefined
    return cursor
  } catch {
    return undefined
  }
}

export const inlineTranscriptFields = (payload: JsonRecord): JsonRecord =>
  Object.fromEntries(
    Object.entries(payload).flatMap(([key, value]) => {
      if (typeof value !== "object" || value === null || !("transcriptBodyField" in value))
        return [[key, value]]
      return "preview" in value ? [[key, value.preview]] : []
    })
  )

export const renderDetailEntry = (
  itemId: string,
  row: StoredDetail,
  content: DetailContent
): DetailEntry => {
  const { key, position, revision } = row
  const payload = inlineTranscriptFields(parseJsonObject(row.payload))
  if (content.resource) payload.detailResource = content.resource
  if (row.category === "tool") {
    payload.isSnapshot = true
    payload.stateRevision = revision
    payload.statePosition = position
  }
  if (row.category === "question") payload.statePosition = position
  if (row.category === "text") {
    Object.assign(payload, {
      sessionUpdate: "agent_message_patch",
      messageId: payload.messageId ?? key,
      text: content.text,
      offset: 0,
      totalLength: row.textLength,
      generation: payload.generation ?? 0,
      stateRevision: revision,
      statePosition: position,
      chatItemId: itemId,
      detailResource: content.textResource
    })
  }
  if (row.category === "plan") {
    payload.markdown = content.text
    payload.stateRevision = revision
    if (row.textLength > (content.text?.length ?? 0)) payload.detailResource = content.textResource
  }
  return { key, position, revision, payload }
}

export const detailWindow = (candidates: Iterable<DetailEntry>, cursor: DetailCursor) => {
  const entries: DetailEntry[] = []
  let bytes = 0
  let hasMore = false
  for (const entry of candidates) {
    bytes += utf8Length(JSON.stringify(entry.payload))
    const full = entries.length >= detailPageLimit || bytes > maxPageBytes
    if (full && entries.length > 0) {
      hasMore = true
      break
    }
    entries.push(entry)
  }

  const reverse = cursor.reverse === true
  const start = entries[0]
  const opposite = start && { position: start.position, key: start.key, reverse: !reverse }
  if (reverse) entries.reverse()
  return { entries, parentKeys: missingParents(entries), hasMore, reverse, opposite }
}

export const detailPage = (
  window: ReturnType<typeof detailWindow>,
  parents: ReadonlyArray<DetailEntry>,
  hasOppositePage: boolean
): Pick<TranscriptItemDetails, "entries" | "nextAfter" | "previousBefore"> => {
  const { entries, hasMore, reverse } = window
  const first = entries[0]
  const end = entries.at(-1)
  const hasPrevious = reverse ? hasMore : hasOppositePage
  const hasNext = reverse ? hasOppositePage : hasMore
  return {
    entries: [...parents.map(parentHeader), ...entries],
    ...(first && hasPrevious ? { previousBefore: encodeCursor(first, true) } : {}),
    ...(end && hasNext ? { nextAfter: encodeCursor(end, false) } : {})
  }
}

const encodeCursor = ({ position, key }: DetailEntry, reverse: boolean) =>
  Encoding.encodeBase64Url(JSON.stringify({ position, key, reverse }))

const missingParents = (entries: ReadonlyArray<DetailEntry>) => {
  const included = new Set(entries.map((entry) => entry.key))
  const parents = new Set<string>()
  for (const { payload } of entries) {
    if (typeof payload.parentToolCallId !== "string") continue
    const key = "tool:" + payload.parentToolCallId
    if (!included.has(key)) parents.add(key)
  }
  return [...parents]
}

const headerFields = [
  "sessionUpdate",
  "toolCallId",
  "title",
  "kind",
  "status",
  "parentToolCallId",
  "isSnapshot",
  "stateRevision",
  "statePosition",
  "detailResource"
]

const parentHeader = (entry: DetailEntry): DetailEntry => {
  const payload: JsonRecord = {}
  for (const field of headerFields) {
    const value = entry.payload[field]
    if (value === undefined) continue
    if (field === "title") {
      if (typeof value === "string") payload.title = value.slice(0, parentTitleLimit)
      continue
    }
    payload[field] = value
  }
  return { ...entry, payload }
}
