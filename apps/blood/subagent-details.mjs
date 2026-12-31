import { isDeepStrictEqual } from "node:util"

import { publicSource } from "./conversation-visibility.mjs"
import { safeDraft, unrestricted } from "./provisional-answer.mjs"
import { identifier } from "./question-fields.mjs"
import { hasHiddenTag } from "./quote-tags.mjs"
import { validId } from "./records.mjs"

const maxPages = 64
const pageLimit = 32
const blockSize = 8192
const previewLimit = 24_000
const headerTitleLimit = 512
const toolKinds = new Set([
  "read",
  "edit",
  "delete",
  "move",
  "search",
  "execute",
  "fetch",
  "switch_mode",
  "web_search",
  "image_generation",
  "agent",
  "question",
  "other"
])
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
const statuses = new Set(["pending", "in_progress", "completed", "failed", "cancelled"])
const outputFields = new Set(["rawOutput", "content", "locations", "diffStats", "toolImages"])
const blockFields = new Set(["position", "nextPosition", "encoding", "revision", "text"])
const privateField =
  /^(?:text|prompt|message|title|rawInput)?(?:is)?(?:think|thoughts?|thinking|reasoning|analysis|private|hidden|secret|confidential|sensitive|internal|redacted|abbreviated|partial|truncated|clipped|incomplete)$/i
const thoughtKind = /(?:^|[_-])(?:think|thinking|thoughts?|reasoning|analysis)(?:[_-]|$)/i
const thought =
  /(?:<|&(?:amp;)*lt;)\s*\/?\s*(?:think(?:ing)?|thoughts?|analysis|reasoning|system|internal|private|hidden)\b/i
const restrictedText =
  /\b(?:thoughts?|thinking|analysis|reasoning|system)\s*[:=]|\b(?:private|hidden|assistant|internal)[ -]*only\b|\((?:response )?(?:truncated|abbreviated|clipped)\)\s*$/i

export async function subagentDetails(read, item, cursor) {
  check(publicRecord(item) && validId(item.id) && validId(item.sessionId))
  check(counter(item.revision) && counter(cursor))
  const path = "sessions/" + item.sessionId + "/transcript/" + item.id
  const pages = await readPages(read, path, item, cursor)
  return hydrate(read, path, mergePages(pages))
}

async function hydrate(read, path, entries) {
  const agents = new Set()
  const result = []
  for (const entry of entries.values()) {
    const parent = entry.payload.parentToolCallId
    if (typeof parent === "string" && entries.has("tool:" + parent) && !agents.has(parent)) continue
    const detail = await publicDetail(read, path, entry)
    if (!detail) continue
    if (detail.kind === "agent") agents.add(detail.toolCallId)
    const { key, position, revision } = entry
    result.push({ key, position, revision, payload: detail })
  }
  return result
}

function check(condition) {
  if (!condition) throw new Error("Subagent details changed")
}

function counter(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function record(value) {
  return value != null && typeof value === "object" && !Array.isArray(value)
}

function publicRecord(value) {
  if (!record(value) || !publicSource(value, "assistant") || !unrestricted(value)) return false
  return [value, value.meta, value._meta, value.metadata].every(publicFields)
}

function publicFields(part) {
  if (part == null) return true
  if (!record(part)) return false
  if ([part.kind, part.type].some((kind) => typeof kind === "string" && thoughtKind.test(kind)))
    return false
  return !Object.keys(part).some(
    (name) => privateField.test(name.replaceAll("_", "")) && part[name] !== false
  )
}

function publicText(text) {
  if (typeof text !== "string" || !text.isWellFormed() || !safeDraft(text)) return false
  if (/(?!\r\n|[\n\t])\p{Cc}|\p{Bidi_Control}/u.test(text)) return false
  const normalized = text
    .normalize("NFKC")
    .replace(/[*_~\x60\\\p{Default_Ignorable_Code_Point}]/gu, "")
    .replace(/%(?:25)*3c|&(?:amp;)*#(?:0*60|x0*3c);?/gi, "<")
  return !thought.test(normalized) && !hasHiddenTag(normalized) && !restrictedText.test(normalized)
}

function opaqueCursor(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.isWellFormed() &&
    !/[\s\p{Cc}]/u.test(value)
  )
}

async function readPages(read, path, item, cursor) {
  const seen = new Set()
  const pages = []
  let after = "latest"
  while (after !== undefined) {
    check(pages.length < maxPages && !seen.has(after) && opaqueCursor(after))
    seen.add(after)
    const page = await read(path + "/details?after=" + encodeURIComponent(after))
    check(publicRecord(page) && page.itemId === item.id && belongs(page, item))
    check(page.revision === item.revision && page.eventCursor === cursor)
    check(page.nextAfter === undefined || (pages.length > 0 && opaqueCursor(page.nextAfter)))
    check(Array.isArray(page.entries) && page.entries.length <= pageLimit * 2)
    check(page.entries.length > 0 || (!pages.length && page.previousBefore === undefined))
    for (const entry of page.entries) verifyEntry(entry, item, cursor)
    pages.push(page.entries)
    after = page.previousBefore
  }
  return pages.toReversed()
}

function belongs(value, item) {
  return (
    (value.sessionId == null || value.sessionId === item.sessionId) &&
    (value.itemId == null || value.itemId === item.id) &&
    (value.chatItemId == null || value.chatItemId === item.id)
  )
}

function verifyEntry(entry, item, cursor) {
  check(record(entry) && record(entry.payload))
  const { key, position, revision, payload } = entry
  check(typeof key === "string" && key.length > 0 && key.isWellFormed() && !key.includes("\0"))
  check(counter(position) && counter(revision) && position <= revision && revision <= cursor)
  check(belongs(entry, item) && belongs(payload, item))
  if (payload.stateRevision !== undefined) check(payload.stateRevision === revision)
  if (payload.statePosition !== undefined) check(payload.statePosition === position)
  if (payload.sessionUpdate !== "tool_call" && payload.sessionUpdate !== "agent_message_patch")
    return

  check(payload.statePosition === position && payload.stateRevision === revision)
  if (payload.sessionUpdate === "tool_call") {
    check(
      payload.isSnapshot === true &&
        identifier(payload.toolCallId) &&
        key === "tool:" + payload.toolCallId
    )
  }
  const resource = payload.detailResource
  if (resource != null) check(resource.itemId === item.id && resource.entryKey === key)
}

function mergePages(pages) {
  const entries = new Map()
  let lastPosition = -1
  for (const page of pages) {
    let start = 0
    while (start < page.length && entries.has(page[start].key)) start++
    const rows = page.slice(start)
    check(rows.length <= pageLimit && (rows.length > 0 || !page.length))
    verifyHeaders(page.slice(0, start), rows, entries)
    for (const entry of rows) {
      check(!entries.has(entry.key) && entry.position > lastPosition)
      entries.set(entry.key, entry)
      lastPosition = entry.position
    }
  }
  return entries
}

function verifyHeaders(headers, rows, entries) {
  const parents = new Set(rows.map((row) => row.payload.parentToolCallId))
  for (const header of headers) {
    const full = entries.get(header.key)
    check(publicRecord(header) && full.payload.sessionUpdate === "tool_call")
    check(parents.delete(full.payload.toolCallId))
    check(header.position === full.position && header.revision === full.revision)
    const expected = select(full.payload, headerFields)
    if (typeof expected.title === "string")
      expected.title = expected.title.slice(0, headerTitleLimit)
    else delete expected.title
    check(isDeepStrictEqual(header.payload, expected))
  }
}

function select(source, names) {
  const result = {}
  for (const name of names) {
    if (Object.hasOwn(source, name)) result[name] = source[name]
  }
  return result
}

async function publicDetail(read, path, entry) {
  const { parentToolCallId, detailResource, ...fields } = entry.payload
  if (!publicRecord(entry) || fields.textResource != null) return undefined
  if (parentToolCallId != null && !identifier(parentToolCallId)) return undefined
  if (detailResource != null && !publicRecord(detailResource)) return undefined
  if (fields.sessionUpdate === "tool_call") return toolSnapshot(read, path, entry, fields)
  if (fields.sessionUpdate !== "agent_message_patch" || !parentToolCallId) return undefined
  if (!publicRecord(fields) || fields.toolCallId != null) return undefined
  return message(read, path, entry)
}

async function message(read, path, { key, position, revision, payload }) {
  const { messageId, parentToolCallId, generation, totalLength, text, detailResource } = payload
  if (!identifier(messageId) || !counter(generation) || !validId(payload.chatItemId))
    return undefined
  const named = key === "message:" + parentToolCallId + ":" + messageId
  if (!named && !(key === messageId && key === "text:" + position)) return undefined
  if (payload.offset !== 0 || !counter(totalLength) || !publicText(text)) return undefined
  if (!text.length || text.length > totalLength || text.length > previewLimit) return undefined
  if (!Array.isArray(detailResource?.fields) || detailResource.fields.length !== 1) return undefined
  const [field] = detailResource.fields
  if (!publicRecord(field) || field.name !== "text" || field.encoding !== "text") return undefined
  check(field.revision === revision && field.generation === generation)
  if (
    !counter(field.sizeBytes) ||
    field.sizeBytes !== totalLength * 2 ||
    !validCount(field.pageCount, totalLength)
  )
    return undefined

  let complete = text
  if (text.length < totalLength) {
    if (text.length < previewLimit - 1) return undefined
    complete = await body(read, path, key, field, text)
    check(text.length === previewLimit || complete.codePointAt(text.length) > 0xffff)
    if (!publicText(complete)) return undefined
  }
  const note = select(payload, [
    "sessionUpdate",
    "parentToolCallId",
    "messageId",
    "chatItemId",
    "phase",
    "offset",
    "totalLength",
    "generation",
    "statePosition",
    "stateRevision"
  ])
  const resource = {
    itemId: detailResource.itemId,
    entryKey: key,
    fields: [
      select(field, ["name", "encoding", "generation", "revision", "sizeBytes", "pageCount"])
    ]
  }
  return { ...note, text: complete, detailResource: resource }
}

function validCount(count, units) {
  if (count === undefined) return true
  return (
    counter(count) &&
    count >= Math.ceil(units / blockSize) &&
    count <= Math.ceil(units / (blockSize - 1))
  )
}

async function toolSnapshot(read, path, entry, fields) {
  const { _meta, rawInput, ...summary } = fields
  if (!toolKinds.has(summary.kind) || !statuses.has(summary.status)) return undefined
  if (rawInput != null && !publicRecord(rawInput)) return undefined
  if (summary.offset != null || summary.totalLength != null) return undefined
  if (_meta != null && !record(_meta)) return undefined
  const { codevisorSubagent: task, ...meta } = _meta ?? {}
  if (!publicRecord({ ...summary, _meta: meta })) return undefined
  if (task !== undefined && !validTask(task, summary.kind)) return undefined

  const agent = summary.kind === "agent"
  if (!agent && !task && !entry.payload.parentToolCallId) return undefined
  const snapshot = select(entry.payload, headerFields)
  if (snapshot.title != null && !publicText(snapshot.title)) delete snapshot.title
  if (task) snapshot._meta = { codevisorSubagent: select(task, ["taskId", "continues"]) }
  const input = inputField(entry)
  if (input === false) return undefined
  delete snapshot.detailResource
  if (!agent && !task) return snapshot

  let value = rawInput
  if (input) {
    check(rawInput === undefined)
    value = parseInput(await body(read, path, entry.key, input))
    check(record(value))
  }
  if (!publicRecord(value)) return undefined
  const names = agent ? ["prompt", "message", "description", "subagent_type"] : ["message"]
  snapshot.rawInput = select(
    value,
    names.filter((name) => publicText(value[name]))
  )
  return snapshot
}

function parseInput(text) {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function validTask(task, kind) {
  if (!publicRecord(task) || !identifier(task.taskId)) return false
  if (kind === "other") return task.continues === undefined
  return kind === "agent" && (task.continues === undefined || typeof task.continues === "boolean")
}

function inputField({ revision, payload }) {
  if (payload.detailResource == null) return undefined
  const { fields } = payload.detailResource
  if (!Array.isArray(fields) || !fields.length) return false
  const seen = new Set()
  for (const field of fields) {
    if (!publicRecord(field) || seen.has(field.name)) return false
    if (!outputFields.has(field.name) && field.name !== "rawInput") return false
    if (field.encoding !== "json" && field.encoding !== "text") return false
    if (!counter(field.sizeBytes) || !counter(field.revision)) return false
    check(field.revision <= revision)
    if (field.pageCount !== undefined && (!counter(field.pageCount) || field.pageCount === 0))
      return false
    if (field.name === "rawInput" && (field.encoding !== "json" || field.generation !== undefined))
      return false
    seen.add(field.name)
  }
  return fields.find((field) => field.name === "rawInput")
}

async function body(read, path, key, field, preview) {
  const url = path + "/body?key=" + encodeURIComponent(key) + "&field=" + field.name + "&position="
  const units = field.encoding === "text" ? field.sizeBytes / 2 : field.sizeBytes
  const limit = Math.ceil(units / (blockSize - 1))
  let size = 0
  const blocks = []
  for (let position = 0; position < limit; position++) {
    const block = await read(url + position)
    check(publicRecord(block) && block.position === position && block.encoding === field.encoding)
    check(Object.keys(block).every((name) => blockFields.has(name)))
    check(block.revision === (field.generation ?? field.revision))
    const { text, nextPosition } = block
    check(
      typeof text === "string" && text.isWellFormed() && text.length > 0 && text.length <= blockSize
    )
    if (blocks.at(-1)?.length === blockSize - 1) check(text.codePointAt(0) > 0xffff)
    if (preview !== undefined && size < preview.length) {
      check(text.startsWith(preview.slice(size, size + text.length)))
    }
    size += field.encoding === "text" ? text.length : Buffer.byteLength(text)
    blocks.push(text)
    if (nextPosition === undefined) {
      check(size === units && (field.pageCount === undefined || field.pageCount === blocks.length))
      return blocks.join("")
    }
    check(nextPosition === position + 1 && size < units && text.length >= blockSize - 1)
    check(field.pageCount === undefined || nextPosition < field.pageCount)
  }
  throw new Error("Incomplete subagent body")
}
