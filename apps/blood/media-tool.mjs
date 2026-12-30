import { toolSummary } from "./activity-groups.mjs"
import { completeResource, publicSource } from "./conversation-visibility.mjs"
import { hasHiddenTag } from "./quote-tags.mjs"
import { timestamp, validId } from "./records.mjs"
import { validName } from "./upload-rules.mjs"

export function toolMedia(item, source, details, eventCursor) {
  if (!mediaSource(source) || !settledItem(item, source)) return false
  if (!currentDetails(details, item, eventCursor)) return false

  const files = verifiedFiles(details.entries, item, eventCursor)
  const target = source.attachment
  const file = files?.get(target.fileId)
  return file !== undefined && matches(file, target)
}

const visibility = new Set(["visibility", "annotations", "audience", "visible", "isVisible"])
const identity = ["sessionId", "chatItemId"]
const attachmentFields = ["fileId", "name", "mimeType", "kind", "sizeBytes"]
const detailLimit = 32
const callLimit = 50
const executionFileLimit = 12
const imageLimit = 8

function publicRecord(value, fields) {
  if (!publicSource(value, "assistant")) return false
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) return false
  return Object.keys(value).every((key) => fields.includes(key) || visibility.has(key))
}

function mediaSource(source) {
  const fields = ["source", "sessionId", "itemId", "createdAt", "attachment", "durationSeconds"]
  if (!publicRecord(source, fields) || source.source !== "tool") return false
  if (!validId(source.itemId) || !validId(source.sessionId) || !timestamp(source.createdAt))
    return false
  if (!attachment(source.attachment)) return false
  if (source.durationSeconds === undefined) return true
  return (
    source.attachment.kind === "file" &&
    Number.isFinite(source.durationSeconds) &&
    source.durationSeconds >= 0
  )
}

function attachment(file) {
  if (!publicRecord(file, attachmentFields) || !validId(file.fileId) || !safeName(file.name))
    return false
  if (!Number.isSafeInteger(file.sizeBytes) || file.sizeBytes <= 0) return false
  if (typeof file.mimeType !== "string") return false
  if (file.kind === "image") return /^image\/[a-z0-9][a-z0-9.+-]{0,126}$/.test(file.mimeType)
  return file.kind === "file" && /^video\/[a-z0-9][a-z0-9.+-]{0,126}$/.test(file.mimeType)
}

function safeName(name) {
  return label(name) && validName(name) && Buffer.byteLength(name) <= 255
}

function label(value) {
  return (
    typeof value === "string" &&
    value.trim() === value &&
    /[^\p{White_Space}\p{Default_Ignorable_Code_Point}]/u.test(value) &&
    !/[\p{Cc}\p{Cs}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(value) &&
    !hidden(value)
  )
}

function matches(file, target) {
  return (
    file.fileId === target.fileId &&
    file.mimeType === target.mimeType &&
    (file.name === undefined || file.name === target.name) &&
    (file.kind === undefined || file.kind === target.kind) &&
    (file.sizeBytes === undefined || file.sizeBytes === target.sizeBytes)
  )
}

const itemFields = [
  "id",
  "sessionId",
  "sequence",
  "role",
  "text",
  "createdAt",
  "updatedAt",
  "revision",
  "isGenerating",
  "hasDetails",
  "turnId",
  "startedAt",
  "endedAt",
  "stopReason",
  "retryable",
  "messageId",
  "phase",
  "textResource",
  "textRevision",
  "textGeneration",
  "textPosition",
  "attachments",
  "initiatedBy"
]

function settledItem(item, source) {
  if (!publicRecord(item, itemFields) || item.role !== "assistant") return false
  if (item.id !== source.itemId || item.sessionId !== source.sessionId) return false
  if (!counter(item.sequence) || (item.initiatedBy !== undefined && item.initiatedBy !== "user"))
    return false
  if (item.turnId !== undefined && !label(item.turnId)) return false
  if (item.messageId !== undefined && !label(item.messageId)) return false
  if (item.isGenerating !== false || item.hasDetails !== true || !counter(item.revision))
    return false
  if (item.stopReason !== "end_turn" || (item.retryable !== undefined && item.retryable !== false))
    return false
  if (item.phase !== undefined && item.phase !== "final") return false
  if (!safeText(item.text) || !completeText(item)) return false
  if (!distinctAttachments(item.attachments, source.attachment.fileId)) return false
  return withinTurn(item, source.createdAt)
}

function completeText(item) {
  const { textResource, textPosition, textRevision, textGeneration } = item
  const counters = [textPosition, textRevision, textGeneration]
  if (textResource === undefined) return counters.every((value) => value === undefined)
  if (!publicRecord(textResource, ["itemId", "entryKey", "fields"]) || !completeResource(item))
    return false
  const [field] = textResource.fields
  return (
    counters.every(counter) &&
    publicRecord(field, ["name", "encoding", "revision", "generation", "pageCount", "sizeBytes"]) &&
    (field.pageCount === undefined || counter(field.pageCount))
  )
}

function withinTurn(item, createdAt) {
  if (!timestamp(item.createdAt) || !timestamp(item.endedAt) || !timestamp(item.updatedAt))
    return false
  const time = Date.parse(createdAt)
  if (
    item.startedAt !== undefined &&
    (!timestamp(item.startedAt) || Date.parse(item.startedAt) > time)
  )
    return false
  return (
    Date.parse(item.createdAt) <= time &&
    time <= Date.parse(item.endedAt) &&
    Date.parse(item.endedAt) <= Date.parse(item.updatedAt)
  )
}

function distinctAttachments(files, id) {
  if (files === undefined) return true
  if (!Array.isArray(files)) return false
  const seen = new Set([id])
  for (const file of files) {
    if (!publicRecord(file, attachmentFields) || !validId(file.fileId) || seen.has(file.fileId))
      return false
    if (!safeName(file.name) || !label(file.mimeType) || !counter(file.sizeBytes)) return false
    if (file.kind !== "image" && file.kind !== "file") return false
    seen.add(file.fileId)
  }
  return true
}

function hidden(text) {
  return hasHiddenTag(text.replace(/[*_~\x60\p{Default_Ignorable_Code_Point}]/gu, ""))
}

function safeText(text) {
  return (
    typeof text === "string" &&
    !hidden(text) &&
    !/(?!\r\n|[\n\t])[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(text)
  )
}

function counter(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function currentDetails(details, item, cursor) {
  if (!publicRecord(details, ["itemId", "sessionId", "revision", "eventCursor", "entries"]))
    return false
  return (
    details.itemId === item.id &&
    details.revision === item.revision &&
    (details.sessionId === undefined || details.sessionId === item.sessionId) &&
    counter(cursor) &&
    details.eventCursor === cursor &&
    Array.isArray(details.entries) &&
    details.entries.length <= detailLimit
  )
}

function verifiedFiles(entries, item, cursor) {
  const files = new Map()
  const keys = new Set()
  const events = new Set()
  let previous = -1
  let answer
  for (const entry of entries) {
    if (!validEntry(entry, item, cursor) || entry.position <= previous || keys.has(entry.key))
      return undefined
    if (events.has(entry.position) || events.has(entry.revision)) return undefined
    events.add(entry.position)
    events.add(entry.revision)
    previous = entry.position
    keys.add(entry.key)

    if (entry.payload.sessionUpdate === "agent_message_patch") {
      if (!completeMessage(entry, item)) return undefined
      if (entry.payload.text && entry.payload.phase !== "commentary") answer = entry
      continue
    }
    if (!completedTool(entry) || !collectFiles(entry.payload, files)) return undefined
  }
  if (!sameAnswer(item, answer)) return undefined
  return files
}

function sameAnswer(item, answer) {
  if (!answer) return item.textResource === undefined
  if (item.textResource?.entryKey !== answer.key || item.phase !== answer.payload.phase)
    return false
  return (
    item.messageId === answer.payload.messageId &&
    item.text === answer.payload.text &&
    item.textRevision === answer.revision &&
    item.textPosition === answer.position &&
    item.textGeneration === answer.payload.generation
  )
}

function validEntry(entry, item, cursor) {
  if (!publicRecord(entry, ["key", "position", "revision", "payload", ...identity])) return false
  if (!counter(entry.position) || !counter(entry.revision)) return false
  if (entry.position > entry.revision || entry.revision > cursor) return false
  const { payload } = entry
  return (
    belongsTo(entry, item) &&
    belongsTo(payload, item) &&
    payload.statePosition === entry.position &&
    payload.stateRevision === entry.revision
  )
}

function belongsTo(row, item) {
  return (
    row != null &&
    (row.sessionId === undefined || row.sessionId === item.sessionId) &&
    (row.chatItemId === undefined || row.chatItemId === item.id)
  )
}

const snapshot = [...identity, "sessionUpdate", "statePosition", "stateRevision"]
const messageFields = [
  ...snapshot,
  "messageId",
  "text",
  "offset",
  "totalLength",
  "generation",
  "phase",
  "attachments"
]

function completeMessage({ key, revision, position, payload }, item) {
  const { detailResource, ...message } = payload
  if (!publicRecord(message, messageFields) || message.chatItemId !== item.id) return false
  if (
    !safeText(message.text) ||
    message.offset !== 0 ||
    message.totalLength !== message.text.length
  )
    return false
  if (!label(message.messageId) || !counter(message.generation)) return false
  if (
    key !== "message::" + message.messageId &&
    !(key === message.messageId && /^text:\d+$/.test(key))
  )
    return false
  if (detailResource?.entryKey !== key) return false
  if (
    message.attachments !== undefined &&
    (!Array.isArray(message.attachments) || message.attachments.length)
  )
    return false
  return completeText({
    id: item.id,
    textPosition: position,
    role: item.role,
    messageId: message.messageId,
    text: message.text,
    textRevision: revision,
    textGeneration: message.generation,
    textResource: detailResource
  })
}

const toolFields = [
  ...snapshot,
  "toolCallId",
  "isSnapshot",
  "serverId",
  "title",
  "name",
  "kind",
  "status",
  "content",
  "rawInput",
  "rawOutput",
  "locations",
  "diffStats",
  "exitCode",
  "_meta",
  "toolImages"
]

function completedTool({ key, payload }) {
  if (!publicRecord(payload, toolFields) || payload.sessionUpdate !== "tool_call") return false
  if (payload.isSnapshot !== true || payload.status !== "completed") return false
  if (!validId(payload.toolCallId) || key !== "tool:" + payload.toolCallId) return false
  if (!label(payload.title) || (payload.name !== undefined && !label(payload.name))) return false
  if (payload.serverId !== undefined && !validId(payload.serverId)) return false
  if (payload.exitCode !== undefined && payload.exitCode !== 0) return false
  if (payload._meta !== undefined && !publicRecord(payload._meta, ["codevisorExecution"]))
    return false
  return (
    payload.kind === undefined ||
    [
      "read",
      "edit",
      "delete",
      "move",
      "search",
      "execute",
      "fetch",
      "web_search",
      "image_generation",
      "other"
    ].includes(payload.kind)
  )
}

function collectFiles(payload, files) {
  const { title, kind, _meta } = payload
  const step = toolSummary({ title, kind, _meta })
  if (!step || (step.integration && step.integration !== "execute")) return false
  if (!collectImages(payload, files)) return false
  const execution = _meta?.codevisorExecution
  if (execution === undefined) return step.integration !== "execute"
  if (step.integration !== "execute" || ![undefined, "other", "execute"].includes(kind))
    return false
  if (
    payload.name !== undefined &&
    toolSummary({ title: payload.name, _meta })?.integration !== "execute"
  )
    return false
  return collectExecution(execution, files)
}

function collectImages({ content = [], toolImages = [] }, files) {
  if (!Array.isArray(content) || !Array.isArray(toolImages) || toolImages.length > imageLimit)
    return false
  const indexed = new Map()
  for (const image of toolImages) {
    if (!attachment(image) || image.kind !== "image" || indexed.has(image.fileId)) return false
    indexed.set(image.fileId, image)
  }
  for (const block of content) {
    if (!publicRecord(block, ["type", "content"]) || block.type !== "content") return false
    const part = block.content
    if (part?.type === "text") {
      if (!publicRecord(part, ["type", "text"]) || !safeText(part.text)) return false
      continue
    }
    if (!publicImage(part, indexed) || files.has(part.attachment.fileId)) return false
    files.set(part.attachment.fileId, part.attachment)
    indexed.delete(part.attachment.fileId)
  }
  return indexed.size === 0
}

function publicImage(part, indexed) {
  if (!publicRecord(part, ["type", "data", "mimeType", "attachment"]) || part.type !== "image")
    return false
  if (
    part.data !== "" ||
    !attachment(part.attachment) ||
    part.mimeType !== part.attachment.mimeType
  )
    return false
  const image = indexed.get(part.attachment.fileId)
  return image !== undefined && matches(image, part.attachment)
}

const executionFields = ["state", "description", "status", "calls", "apps", "icon", "activeIcon"]
const callFields = ["path", "title", "icon", "machine", "ok", "ms", "files"]

function collectExecution(execution, files) {
  if (!publicRecord(execution, executionFields) || execution.state !== "completed") return false
  if (execution.description !== undefined && !safeText(execution.description)) return false
  if (execution.status !== undefined && !safeText(execution.status)) return false
  if (!Array.isArray(execution.calls) || execution.calls.length > callLimit) return false
  const before = files.size
  for (const call of execution.calls) {
    if (!successfulCall(call)) return false
    for (const file of call.files ?? []) {
      if (!executionFile(file) || files.has(file.fileId)) return false
      files.set(file.fileId, file)
    }
  }
  return files.size - before <= executionFileLimit
}

function successfulCall(call) {
  if (!publicRecord(call, callFields) || call.ok !== true || !label(call.path)) return false
  if (call.machine !== undefined && !label(call.machine)) return false
  if (call.title !== undefined && !label(call.title)) return false
  if (call.ms !== undefined && (!Number.isFinite(call.ms) || call.ms < 0)) return false
  return call.files === undefined || Array.isArray(call.files)
}

function executionFile(file) {
  if (!publicRecord(file, attachmentFields) || !validId(file.fileId)) return false
  if (file.name !== undefined && !safeName(file.name)) return false
  if (file.mimeType !== undefined && !label(file.mimeType)) return false
  if (file.kind !== undefined && !["image", "file"].includes(file.kind)) return false
  return (
    file.sizeBytes === undefined || (Number.isSafeInteger(file.sizeBytes) && file.sizeBytes > 0)
  )
}
