import { hash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { textField } from "./conversation-visibility.mjs"

const confirmations = new WeakMap()
const itemFields = new Set([
  "id",
  "sessionId",
  "sequence",
  "role",
  "text",
  "createdAt",
  "updatedAt",
  "isGenerating",
  "hasDetails",
  "turnId",
  "startedAt",
  "messageId",
  "phase",
  "revision",
  "textResource",
  "textGeneration",
  "textRevision",
  "textPosition",
  "attachments",
  "setupRequests",
  "interactions",
  "iosBuilds",
  "pluginSetups",
  "apps",
  "planDocument",
  "planResource",
  "planProposedAt",
  "planResumedAt"
])
const detailFields = new Set(["itemId", "revision", "eventCursor", "entries", "previousBefore"])
const resourceFields = new Set(["itemId", "entryKey", "fields"])
const textFields = new Set(["name", "encoding", "sizeBytes", "revision", "generation", "pageCount"])
const detailPageLimit = 32
const blockSize = 8192
const restricted =
  /^(?:text)?(?:is)?(?:secret|sensitive|confidential|redacted|private|hidden|internal|nested|subagent|incomplete|clipped|partial|truncated)$/i
const parentFields = ["parentToolUseId", "parent_tool_use_id", "parent_tool_call_id", "subagentId"]
const classification = /\b(?:SECRET|HIDDEN|INTERNAL|PRIVATE|SENSITIVE|CONFIDENTIAL|REDACTED)\b/
const marker =
  /\b(?:secret|sensitive|hidden|private|internal|confidential|redacted|analysis|reasoning)\s*[:=]/i
const credential =
  /(?:pass(?:word|wd|phrase)|secret|token|credential|cookie|authorization|(?:api|private|access|auth|ssh|signing)[ _-]?key)["']?\s*[:=]|\bbearer\s+\S/i
const token =
  /-----BEGIN\b|\b(?:sk[-_]|gh[pousr]_|github_pat_|glpat-|xox[baprs]-|npm_|pypi-|eyJ[\w-]*\.)[\w-]+/i
const accessKey = /\b(?:(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[\w-]{16,})/
const restrictedText = [classification, marker, credential, token, accessKey]

export function provisionalCandidate(listing, page) {
  const item = page.items.at(-1)
  if (item.phase !== undefined || !item.text.trim() || typeof item.hasDetails !== "boolean")
    return false
  if (!onlyFields(item, itemFields) || !positive(item.revision) || !positive(item.textPosition))
    return false
  if (!positive(item.textRevision) || item.textRevision < item.textPosition) return false
  if (item.textRevision > page.eventCursor || !validGeneration(item.textGeneration)) return false
  if (page.nextAfter !== undefined && page.nextAfter !== "after:" + item.sequence) return false

  const summary = listing.sessions.find((session) => session?.id === page.session.id)
  if (![listing, summary, page.conversation.at(-1)].every(unrestricted)) return false
  return completeText(item) && safeDraft(item.text)
}

export function confirmAnswer(data, { answer, cursor, revision, id }) {
  if (data.itemId !== id || data.revision !== revision || data.eventCursor !== cursor)
    return undefined
  if (!onlyFields(data, detailFields) || !latestWindow(data)) return undefined
  if (!matchingTail(data.entries.at(-1), answer)) return undefined
  if (data.entries.slice(0, -1).some((entry) => conflicts(entry, answer))) return undefined

  const signature = fingerprint(answer)
  return (current) => {
    const proof = {}
    confirmations.set(proof, { cursor, signature, current })
    return proof
  }
}

export function confirmedAnswer(proof, route, page) {
  const snapshot = confirmations.get(proof)
  if (!snapshot || snapshot.cursor !== page.eventCursor) return false
  return snapshot.signature === fingerprint(page.items.at(-1)) && snapshot.current(route, page)
}

export function unrestricted(source) {
  if (!source || restrictedFields(source)) return false
  for (const meta of [source.meta, source._meta, source.metadata]) {
    if (meta == null) continue
    if (meta.meta != null || meta._meta != null || meta.metadata != null || restrictedFields(meta))
      return false
  }
  return true
}

export function safeDraft(text) {
  const normalized = text
    .normalize("NFKD")
    .replace(/[\p{M}\p{Default_Ignorable_Code_Point}*`~]/gu, "")
  return !restrictedText.some((pattern) => pattern.test(normalized))
}

function fingerprint(item) {
  return hash("sha256", JSON.stringify(item))
}

function latestWindow({ previousBefore, entries }) {
  if (previousBefore === undefined) return entries.length <= detailPageLimit
  return typeof previousBefore === "string" && previousBefore.length > 0
}

function conflicts({ payload, position, revision }, item) {
  if (payload.statePosition !== undefined && payload.statePosition !== position) return true
  if (payload.stateRevision !== undefined && payload.stateRevision !== revision) return true
  return revision >= item.textRevision || payload.messageId === item.messageId
}

function onlyFields(source, fields) {
  return Object.keys(source).every((key) => fields.has(key))
}

function restrictedFields(source) {
  if (parentFields.some((field) => source[field] != null)) return true
  if (source.complete === false || source.isComplete === false) return true
  return Object.keys(source).some((key) => restricted.test(key) && source[key] !== false)
}

function positive(value) {
  return Number.isSafeInteger(value) && value > 0
}

function validGeneration(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function completeText(item) {
  const field = textField(item)
  if (!field || !positive(field.pageCount) || field.sizeBytes !== item.text.length * 2) return false
  if (field.pageCount < Math.ceil(item.text.length / blockSize)) return false
  if (field.pageCount > Math.ceil(item.text.length / (blockSize - 1))) return false
  if (!onlyFields(item.textResource, resourceFields) || !onlyFields(field, textFields)) return false
  const { messageId, textPosition, textResource } = item
  if (typeof messageId !== "string" || !messageId.trim() || !messageId.isWellFormed()) return false
  if (/[\p{Cc}\p{Bidi_Control}]/u.test(messageId)) return false
  if (textResource.entryKey === "message::" + messageId) return true
  return textResource.entryKey === messageId && messageId === "text:" + textPosition
}

function matchingTail(entry, item) {
  const payload = {
    sessionUpdate: "agent_message_patch",
    chatItemId: item.id,
    messageId: item.messageId,
    text: item.text,
    offset: 0,
    totalLength: item.text.length,
    statePosition: item.textPosition,
    stateRevision: item.textRevision,
    generation: item.textGeneration,
    detailResource: item.textResource
  }
  return isDeepStrictEqual(entry, {
    key: item.textResource.entryKey,
    position: item.textPosition,
    revision: item.textRevision,
    payload
  })
}
