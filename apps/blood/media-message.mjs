import { isDeepStrictEqual } from "node:util"

import { assistantReferences } from "./assistant-media.mjs"
import { completeResource, publicSource } from "./conversation-visibility.mjs"
import { hasHiddenTag } from "./quote-tags.mjs"
import { timestamp, validId } from "./records.mjs"
import { validAttachments } from "./upload-rules.mjs"

export function messageMedia(item, source, mirror) {
  if (!sameItemSource(item, source)) return false
  return messageAttachment(item, source.attachment, mirror)
}

export function messageAttachment(item, attachment, mirror) {
  if (!settledMessage(item) || !completeText(item)) return false
  if (!ownsAttachment(item, attachment)) return false
  return mirror === undefined || sameConversation(item, mirror)
}

const mediaKeys = ["source", "attachment", "itemId", "sessionId", "createdAt", "durationSeconds"]
const fileKeys = ["fileId", "name", "mimeType", "sizeBytes", "kind"]
const conversationKeys = ["id", "role", "text", "createdAt", "isGenerating", "attachments"]
const transcriptKeys = [
  ...conversationKeys,
  "messageId",
  "sessionId",
  "sequence",
  "revision",
  "updatedAt",
  "hasDetails",
  "turnId",
  "startedAt",
  "endedAt",
  "stopReason",
  "retryable",
  "phase",
  "textResource",
  "textGeneration",
  "textRevision",
  "textPosition",
  "initiatedBy",
  "visibility",
  "visible",
  "isVisible",
  "audience",
  "channel",
  "isSnapshot"
]

function onlyKeys(row, allowed) {
  return (
    row !== null &&
    typeof row === "object" &&
    Object.getPrototypeOf(row) === Object.prototype &&
    Object.keys(row).every((key) => allowed.includes(key))
  )
}

function sameItemSource(item, source) {
  if (!onlyKeys(source, mediaKeys) || source.source !== "message") return false
  if (!sameItem(item, source)) return false
  if (!validId(source.sessionId) || !validId(source.itemId) || !timestamp(source.createdAt))
    return false

  const { attachment, durationSeconds } = source
  if (!onlyKeys(attachment, fileKeys) || !validFiles(item, [attachment])) return false
  if (attachment.sizeBytes <= 0) return false
  if (attachment.kind === "image")
    return attachment.mimeType.startsWith("image/") && durationSeconds === undefined
  if (!attachment.mimeType.startsWith("video/")) return false
  return durationSeconds === undefined || (Number.isFinite(durationSeconds) && durationSeconds >= 0)
}

function sameItem(item, source) {
  return (
    onlyKeys(item, transcriptKeys) &&
    item.id === source.itemId &&
    item.sessionId === source.sessionId &&
    item.createdAt === source.createdAt &&
    counter(item.sequence) &&
    counter(item.revision) &&
    typeof item.hasDetails === "boolean" &&
    timestamp(item.updatedAt) &&
    Date.parse(item.updatedAt) >= Date.parse(item.createdAt)
  )
}

function counter(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function identifier(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 512 &&
    !/[\s\p{Cc}\p{Cf}\p{Cs}]/u.test(value)
  )
}

function settledMessage(item) {
  if (item.isGenerating !== false || !publicSource(item, item.role)) return false
  if (item.initiatedBy !== undefined && item.initiatedBy !== "user") return false
  if (item.messageId !== undefined && !identifier(item.messageId)) return false
  if (item.retryable !== undefined && item.retryable !== false) return false
  if (item.role === "user")
    return (
      !item.hasDetails &&
      item.phase === undefined &&
      item.turnId === undefined &&
      item.startedAt === undefined &&
      item.endedAt === undefined &&
      item.stopReason === undefined
    )

  if (item.role !== "assistant") return false
  if (item.phase !== undefined && item.phase !== "final") return false
  if (item.stopReason !== undefined && item.stopReason !== "end_turn") return false
  if (item.turnId !== undefined && !identifier(item.turnId)) return false
  return settledTimes(item)
}

function settledTimes({ createdAt, updatedAt, startedAt, endedAt, turnId, stopReason }) {
  if (startedAt !== undefined && !timestamp(startedAt)) return false
  if (endedAt === undefined)
    return startedAt === undefined && turnId === undefined && stopReason === undefined
  return (
    timestamp(endedAt) &&
    Date.parse(endedAt) >= Date.parse(createdAt) &&
    Date.parse(endedAt) >= Date.parse(startedAt ?? createdAt) &&
    Date.parse(endedAt) <= Date.parse(updatedAt)
  )
}

function completeText(item) {
  const { text, textResource, textRevision, textGeneration, textPosition } = item
  if (typeof text !== "string" || !text.isWellFormed()) return false
  if (/(?!\r\n|[\n\t])\p{Cc}|\p{Bidi_Control}/u.test(text)) return false
  if (hiddenText(text.replace(/[*_~\x60]/gu, ""))) return false

  const counters = [textRevision, textGeneration, textPosition]
  if (textResource === undefined) return counters.every((value) => value === undefined)
  if (!onlyKeys(textResource, ["itemId", "entryKey", "fields"]) || !completeResource(item))
    return false
  if (!counters.every((value) => value === undefined || counter(value))) return false
  if (!matchesEntry(item, textResource.entryKey)) return false
  return completeField(textResource.fields[0])
}

function hiddenText(text) {
  if (hasHiddenTag(text)) return true
  const prefix = /(?:<|&(?:amp;)*lt;)\s*(?:\/\s*)?([a-z]{5,9})$/i.exec(text)
  return prefix !== null && "codevisor".startsWith(prefix[1].toLowerCase())
}

function matchesEntry(item, key) {
  if (key.startsWith("message::"))
    return item.messageId !== undefined && key === "message::" + item.messageId
  if (item.role === "assistant") return item.messageId === key
  return item.messageId === undefined
}

function completeField(field) {
  const keys = ["name", "encoding", "sizeBytes", "revision", "generation", "pageCount"]
  return (
    onlyKeys(field, keys) &&
    counter(field.revision) &&
    (field.generation === undefined || counter(field.generation)) &&
    (field.pageCount === undefined || (counter(field.pageCount) && field.pageCount > 0))
  )
}

function validFiles(item, refs) {
  if (item.role === "assistant") return !!assistantReferences(refs)
  return validAttachments(refs)
}

function ownsAttachment(item, attachment) {
  const refs = item.attachments
  if (!validFiles(item, refs) || !refs.every(publicFile)) return false
  const match = refs.find((ref) => ref.fileId === attachment.fileId)
  return isDeepStrictEqual(match, attachment)
}

function publicFile(ref) {
  const { name } = ref
  return (
    onlyKeys(ref, fileKeys) &&
    Buffer.byteLength(name) <= 255 &&
    name.trim() === name &&
    /[^\p{White_Space}\p{Default_Ignorable_Code_Point}]/u.test(name) &&
    !/[\p{Zl}\p{Zp}]/u.test(name) &&
    !hasHiddenTag(name)
  )
}

function sameConversation(item, mirror) {
  if (!onlyKeys(mirror, transcriptKeys)) return false
  if (!conversationKeys.every((key) => Object.hasOwn(mirror, key))) return false
  if (mirror.messageId !== item.messageId) return false
  return Object.keys(mirror).every((key) => isDeepStrictEqual(mirror[key], item[key]))
}
