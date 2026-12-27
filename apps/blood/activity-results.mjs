import { createHash } from "node:crypto"

import { hasHiddenTag } from "./quote-tags.mjs"

const sourceLimit = 64 * 1024
const byteLimit = 8 * 1024
const lineLimit = 100
const identifierLimit = 512
const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" })
const hiddenTag = /(?:<|&(?:amp;)*lt;)\s*(?:\/\s*)?codevisor-/i
const visible = /[^\p{White_Space}\p{Default_Ignorable_Code_Point}]/u

export function toolResult(parent, entry, step) {
  if (!completeCall(entry, step)) return undefined
  const parts = publicParts(entry.payload.content)
  if (!parts) return undefined

  let text = parts.join("\n")
  const cutoff = text.search(hiddenTag)
  if (cutoff >= 0) {
    if (!step.guide) return undefined
    text = text.slice(0, cutoff)
  }
  if (step.integration === "execute") text = workflowText(parts[0], entry.payload.status)
  if (!text || !safeText(text)) return undefined

  const source = text.replace(/\r\n|[\u2028\u2029]/g, "\n")
  const output = preview(source)
  if (!visible.test(output)) return undefined

  const digest = fingerprint(parent, entry, step, parts)
  const route = parent + ":" + entry.position + ":" + digest
  return { route, ok: true, output, truncated: cutoff >= 0 || output !== source }
}

function fingerprint(parent, { key, position, revision, payload }, step, parts) {
  const identity = [
    parent,
    key,
    position,
    revision,
    payload.stateRevision,
    payload.serverId,
    payload.sessionId,
    payload.chatItemId,
    payload.toolCallId,
    payload.kind,
    payload.name,
    payload.title,
    payload.status,
    step.integration,
    step.state,
    step.text,
    parts
  ]
  return createHash("sha256").update(JSON.stringify(identity)).digest("hex")
}

const toolFields = new Set([
  "sessionUpdate",
  "serverId",
  "sessionId",
  "chatItemId",
  "toolCallId",
  "isSnapshot",
  "statePosition",
  "stateRevision",
  "title",
  "kind",
  "name",
  "status",
  "content",
  "annotations",
  "rawInput",
  "rawOutput",
  "exitCode",
  "locations",
  "diffStats",
  "meta",
  "_meta"
])

function completeCall(entry, step) {
  const { payload } = entry
  if (payload.sessionUpdate !== "tool_call" || !validSnapshot(entry)) return false
  if (payload.status !== "completed" && payload.status !== "failed") return false
  if (step.state !== undefined && step.state !== payload.status) return false
  if (!Object.keys(payload).every((field) => toolFields.has(field))) return false
  if (payload.kind !== undefined && payload.kind !== step.kind) return false
  if (step.kind === "agent" || step.kind === "question") return false
  if (payload.serverId !== undefined && !identifier(payload.serverId)) return false
  if (payload.name !== undefined && !identifier(payload.name)) return false
  if (!publicAnnotations(payload.annotations)) return false
  return publicMeta(payload._meta) && publicMeta(payload.meta)
}

function validSnapshot({ key, position, revision, payload }) {
  if (!identifier(payload.toolCallId)) return false
  if (key !== undefined && key !== "tool:" + payload.toolCallId) return false
  if (payload.isSnapshot !== undefined && payload.isSnapshot !== true) return false
  if (payload.statePosition !== undefined && payload.statePosition !== position) return false
  if (revision !== undefined && !validRevision(revision)) return false
  if (payload.stateRevision === undefined) return true
  return validRevision(payload.stateRevision) && payload.stateRevision === revision
}

function validRevision(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function identifier(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= identifierLimit &&
    value === value.trim() &&
    !/[\p{Cc}\p{Cs}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(value) &&
    !hasHiddenTag(value)
  )
}

function publicMeta(meta) {
  if (meta == null) return true
  if (!record(meta)) return false
  if (meta.codevisorSkill != null && !record(meta.codevisorSkill)) return false
  if (meta.codevisorExecution != null && !record(meta.codevisorExecution)) return false
  if (meta.audience !== undefined && !userAudience(meta.audience)) return false
  return (
    !meta.private &&
    !meta.isPrivate &&
    !meta.hidden &&
    !meta.partial &&
    !meta.truncated &&
    meta.origin == null &&
    meta.attribution == null &&
    meta.codevisorSubagent == null &&
    (meta.visibility == null || meta.visibility === "public") &&
    publicAnnotations(meta.annotations)
  )
}

const annotationFields = new Set(["audience", "priority", "lastModified"])

function publicAnnotations(annotations) {
  if (annotations === undefined) return true
  if (!record(annotations)) return false
  if (!Object.keys(annotations).every((key) => annotationFields.has(key))) return false
  return userAudience(annotations.audience)
}

function userAudience(audience) {
  return (
    Array.isArray(audience) &&
    audience.includes("user") &&
    audience.every((role) => role === "user" || role === "assistant")
  )
}

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function publicParts(content) {
  if (!Array.isArray(content) || !content.length) return undefined
  const parts = []
  let bytes = 0
  for (const part of content) {
    if (!publicBlock(part, "content") || !publicBlock(part.content, "text")) return undefined
    const { text } = part.content
    if (typeof text !== "string" || text.length > sourceLimit) return undefined
    bytes += Buffer.byteLength(text)
    if (bytes + parts.length > sourceLimit || !safeCharacters(text)) return undefined
    parts.push(text)
  }
  return parts
}

function publicBlock(value, type) {
  if (!record(value) || value.type !== type) return false
  if (!Object.keys(value).every((key) => key === "type" || key === type || key === "annotations"))
    return false
  return publicAnnotations(value.annotations)
}

function safeText(text) {
  return !hasHiddenTag(text) && safeCharacters(text)
}

function safeCharacters(text) {
  return !/(?!\r\n|[\n\t])[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(text)
}

const workflowDepth = 8
const workflowMetadata = new Set([
  "logs",
  "stack",
  "stacktrace",
  "descriptor",
  "descriptors",
  "artifacts",
  "rawinput",
  "rawoutput",
  "outputpath",
  "metadata",
  "meta",
  "_meta"
])
const descriptorTypes = new Set([
  "artifact_ref",
  "image",
  "audio",
  "resource",
  "resource_link",
  "resourceLink",
  "terminal"
])

function workflowText(text, status) {
  if (!jsonContainer(text)) return withoutFrames(text)
  if (status !== "completed") return undefined

  try {
    const wrapper = JSON.parse(text)
    if (!record(wrapper) || !Object.hasOwn(wrapper, "result")) return undefined
    const result = workflowValue(wrapper.result, 0)
    if (typeof result === "string") return result
    return JSON.stringify(result, null, 2)
  } catch {
    return undefined
  }
}

function jsonContainer(text) {
  return /^\s*[[{]/u.test(text)
}

function workflowValue(value, depth) {
  if (depth >= workflowDepth) throw new Error("Nested workflow result")
  if (value === null) return undefined
  if (typeof value === "string") return workflowString(value, depth)
  if (Array.isArray(value)) return workflowArray(value, depth)
  if (!record(value)) return value
  if (value.fileId != null || descriptorTypes.has(value.type)) return undefined
  return workflowObject(value, depth)
}

function workflowString(text, depth) {
  if (!safeText(text)) throw new Error("Invalid workflow text")
  if (!jsonContainer(text)) return withoutFrames(text)

  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    return withoutFrames(text)
  }
  return workflowValue(parsed, depth + 1)
}

function workflowArray(items, depth) {
  const cleaned = items.map((item) => workflowValue(item, depth + 1))
  const kept = cleaned.filter((item) => item !== undefined)
  if (items.length && !kept.length) return undefined
  return kept
}

function workflowObject(value, depth) {
  const fields = []
  for (const [name, child] of Object.entries(value)) {
    if (workflowMetadata.has(name.toLowerCase())) continue
    if (!safeText(name)) throw new Error("Invalid workflow field")
    const kept = workflowValue(child, depth + 1)
    if (kept !== undefined) fields.push([name, kept])
  }
  if (!fields.length) return undefined
  if (fields.length === 1 && fields[0][0] === "value") return fields[0][1]
  return Object.fromEntries(fields)
}

function withoutFrames(text) {
  return text
    .split(/\r\n|[\n\u2028\u2029]/)
    .filter((line) => !/^\s*at\s+/.test(line))
    .map((line) => line.replace(/[ \t]at\s+(?:<anonymous>|file:|node:|[\w$.]+\s*\().*$/, ""))
    .join("\n")
}

function preview(source) {
  const lines = source.split("\n", lineLimit).join("\n")
  if (Buffer.byteLength(lines) <= byteLimit) return lines

  let remaining = byteLimit
  for (const { index, segment } of graphemes.segment(lines)) {
    remaining -= Buffer.byteLength(segment)
    if (remaining < 0) return lines.slice(0, index)
  }
  return lines
}
