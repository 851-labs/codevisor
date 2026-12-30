import { isDeepStrictEqual } from "node:util"

import { completeResource, publicSource } from "./conversation-visibility.mjs"
import { hasHiddenTag, isMessageUuid } from "./quote-tags.mjs"
import { validId } from "./records.mjs"
import { attachmentLimit, maxAttachmentBytes } from "./staging.mjs"
import { validAttachments, validName } from "./upload-rules.mjs"

export function assistantMedia(item, page) {
  if (!settledAssistant(item) || !publicPage(page, item.sessionId)) return undefined
  if (!boundMessage(item, page)) return undefined
  return assistantReferences(item.attachments === undefined ? [] : item.attachments)
}

export function assistantReferences(attachments) {
  if (!Array.isArray(attachments) || attachments.length > attachmentLimit) return undefined
  const files = []
  const ids = new Set()
  for (const ref of attachments) {
    if (!validReference(ref) || ids.has(ref.fileId)) return undefined
    const { fileId, name, mimeType, sizeBytes, kind } = ref
    ids.add(fileId)
    files.push({ fileId, name, mimeType, sizeBytes, kind })
  }
  return files
}

const generatedId = /^generated-[a-f\d]{64}$/
const toolImageId = /^tool-image-[a-f\d]{64}$/
const imageType = /^image\/[a-z\d][a-z\d!#$&^_.+-]{0,126}$/i
const fileFields = ["fileId", "name", "mimeType", "sizeBytes", "kind"]
const messageFields = ["id", "role", "messageId", "text", "createdAt", "isGenerating"]
const transcriptFields = new Set([
  ...messageFields,
  "sessionId",
  "sequence",
  "revision",
  "updatedAt",
  "hasDetails",
  "turnId",
  "startedAt",
  "endedAt",
  "stopReason",
  "stopDetail",
  "stopKind",
  "retryable",
  "planDocument",
  "planProposedAt",
  "planResumedAt",
  "attachments",
  "phase",
  "textResource",
  "planResource",
  "textGeneration",
  "textRevision",
  "textPosition",
  "setupRequests",
  "interactions",
  "iosBuilds",
  "pluginSetups",
  "apps",
  "initiatedBy",
  "visible",
  "isVisible",
  "visibility",
  "channel",
  "audience",
  "annotations",
  "isSnapshot"
])

function settledAssistant(item) {
  if (item?.role !== "assistant" || item.isGenerating !== false) return false
  if (!publicSource(item, "assistant")) return false
  if (!Object.keys(item).every((key) => transcriptFields.has(key))) return false
  if (item.initiatedBy != null && item.initiatedBy !== "user") return false
  if (![item.sequence, item.revision].every(optionalCounter)) return false
  if (!validId(item.id) || !publicText(item.text) || !completeResource(item)) return false
  if (item.phase !== "commentary") return true
  return (
    isMessageUuid(item.id) &&
    typeof item.messageId === "string" &&
    item.messageId.trim() !== "" &&
    item.text.trim() !== ""
  )
}

function optionalCounter(value) {
  return value === undefined || (Number.isSafeInteger(value) && value >= 0)
}

function publicText(text) {
  if (typeof text !== "string" || !text.isWellFormed()) return false
  if (/(?!\r\n|[\n\t])[\p{Cc}\p{Bidi_Control}]/u.test(text)) return false
  const plain = text.replace(/[*_~`\p{Default_Ignorable_Code_Point}]/gu, "")
  if (hasHiddenTag(plain)) return false
  const prefix = /(?:<|&(?:amp;)*lt;)\s*(?:\/\s*)?([a-z]{5,9})$/i.exec(plain)
  return !prefix || !"codevisor".startsWith(prefix[1].toLowerCase())
}

function publicPage(page, sessionId) {
  if (!publicSource(page) || !Array.isArray(page.items)) return false
  if (!validId(sessionId) || page.session?.id !== sessionId) return false
  const { origin, ...session } = page.session
  if (origin != null && !["codevisor", "imported", "herdman"].includes(origin)) return false
  return session.latestBotMessage == null && publicSource(session)
}

function boundMessage(item, { items, conversation }) {
  const index = items.indexOf(item)
  if (index < 0 || !uniqueMessage(items, index, item.id)) return false
  if (conversation === undefined) return true
  if (!Array.isArray(conversation) || conversation.length !== items.length) return false
  if (!uniqueMessage(conversation, index, item.id)) return false

  const copy = conversation[index]
  if (!publicSource(copy, "assistant")) return false
  if (!messageFields.every((key) => copy[key] === item[key])) return false
  const { attachments = [], ...fields } = copy
  if (!isDeepStrictEqual(attachments, item.attachments ?? [])) return false
  return Object.keys(fields).every((key) => isDeepStrictEqual(fields[key], item[key]))
}

function uniqueMessage(rows, index, id) {
  const key = id.toLowerCase()
  return !rows.some(
    (other, at) => at !== index && typeof other?.id === "string" && other.id.toLowerCase() === key
  )
}

function validReference(ref) {
  if (!ref || typeof ref !== "object" || Object.getPrototypeOf(ref) !== Object.prototype)
    return false
  if (
    Reflect.ownKeys(ref).length !== fileFields.length ||
    !fileFields.every((key) => Object.hasOwn(ref, key))
  )
    return false
  if (!safeName(ref.name) || typeof ref.fileId !== "string" || typeof ref.mimeType !== "string")
    return false
  if (ref.kind === "image" && !ref.mimeType.startsWith("image/")) return false
  if (generatedId.test(ref.fileId)) return validImage(ref)
  if (toolImageId.test(ref.fileId))
    return validImage(ref) && ref.name === toolImageName(ref.mimeType)
  return validAttachments([ref])
}

function safeName(name) {
  return (
    validName(name) &&
    Buffer.byteLength(name) <= 255 &&
    name.trim() === name &&
    /[^\p{White_Space}\p{Default_Ignorable_Code_Point}]/u.test(name) &&
    !/[\p{Zl}\p{Zp}]/u.test(name) &&
    publicText(name)
  )
}

function toolImageName(mimeType) {
  const subtype = mimeType.slice("image/".length).split("+", 1)[0]
  return "Tool image." + subtype
}

function validImage({ kind, mimeType, sizeBytes }) {
  return (
    kind === "image" &&
    imageType.test(mimeType) &&
    Number.isSafeInteger(sizeBytes) &&
    sizeBytes >= 0 &&
    sizeBytes <= maxAttachmentBytes
  )
}
