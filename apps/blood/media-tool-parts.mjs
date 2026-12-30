import { isDeepStrictEqual } from "node:util"

import { publicSource } from "./conversation-visibility.mjs"
import { hasHiddenTag } from "./quote-tags.mjs"
import { validId } from "./records.mjs"
import { validName } from "./upload-rules.mjs"

export const attachmentFields = ["fileId", "name", "mimeType", "kind", "sizeBytes"]

const visibility = new Set(["visibility", "annotations", "audience", "visible", "isVisible"])

const imageLimit = 8
const maxImageBytes = 20 * 1024 * 1024

export function publicRecord(value, fields) {
  if (!publicSource(value, "assistant")) return false
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) return false
  return Object.keys(value).every((key) => fields.includes(key) || visibility.has(key))
}

export function label(value) {
  return (
    typeof value === "string" &&
    value.trim() === value &&
    /[^\p{White_Space}\p{Default_Ignorable_Code_Point}]/u.test(value) &&
    !/[\p{Cc}\p{Cs}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(value) &&
    !hidden(value)
  )
}

export function safeText(text) {
  return (
    typeof text === "string" &&
    !hidden(text) &&
    !/(?!\r\n|[\n\t])[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(text)
  )
}

export function attachment(file) {
  if (!publicRecord(file, attachmentFields) || !validId(file.fileId) || !safeName(file.name))
    return false
  if (!Number.isSafeInteger(file.sizeBytes) || file.sizeBytes <= 0) return false
  if (typeof file.mimeType !== "string") return false
  if (file.kind === "image") return /^image\/[a-z0-9][a-z0-9.+-]{0,126}$/.test(file.mimeType)
  return file.kind === "file" && /^video\/[a-z0-9][a-z0-9.+-]{0,126}$/.test(file.mimeType)
}

export function safeName(name) {
  return label(name) && validName(name) && Buffer.byteLength(name) <= 255
}

export function collectImages(payload, files) {
  const { toolImages = [] } = payload
  if (!Array.isArray(toolImages) || toolImages.length > imageLimit) return false

  const indexed = new Map()
  for (const image of toolImages) {
    if (!attachment(image) || image.kind !== "image") return false
    if (image.sizeBytes > maxImageBytes || files.has(image.fileId)) return false
    indexed.set(image.fileId, image)
  }
  if (!validImageParts(payload, indexed)) return false

  for (const [id, image] of indexed) files.set(id, image)
  return true
}

function validImageParts({ content = [], rawOutput, toolImages = [] }, indexed) {
  if (!Array.isArray(content)) return false
  const acp = imageIds(content, acpPart, indexed)
  if (!acp || (content.length && acp.length !== indexed.size)) return false

  const raw = rawImageIds(rawOutput, indexed)
  if (!raw) return false
  if (!raw.length) return acp.length === toolImages.length
  if (raw.length !== indexed.size) return false
  if (acp.length && !isDeepStrictEqual(acp, raw)) return false
  if (toolImages.length === indexed.size) return true
  return acp.length > 0 && mirroredIndex(toolImages, raw)
}

function hidden(text) {
  return hasHiddenTag(text.replace(/[*_~\x60\p{Default_Ignorable_Code_Point}]/gu, ""))
}

function mirroredIndex(images, ids) {
  if (images.length !== ids.length * 2) return false
  return ids.every(
    (id, index) =>
      images[index].fileId === id && isDeepStrictEqual(images[index], images[index + ids.length])
  )
}

function rawImageIds(output, indexed) {
  if (output == null) return []
  if (Array.isArray(output)) return imageIds(output, claudePart, indexed)
  if (typeof output === "string") return safeText(output) ? [] : undefined
  if (output.content === undefined && !indexed.size) return []
  if (compatibleAttachment(output, indexed)) return []
  if (!publicRecord(output, ["content", "isError", "structuredContent", "_meta"])) return undefined
  if (output.isError !== undefined && output.isError !== false) return undefined
  if (output.structuredContent != null || output._meta != null) return undefined
  if (!Array.isArray(output.content)) return undefined
  return imageIds(output.content, directPart, indexed)
}

function compatibleAttachment(output, indexed) {
  if (!publicRecord(output, ["attachment"]) || !attachment(output.attachment)) return false
  const file = output.attachment
  if (file.kind === "file") return !indexed.has(file.fileId)
  return indexed.size === 1 && matchesStored(file, indexed)
}

function matchesStored(file, indexed) {
  if (!publicRecord(file, attachmentFields)) return false
  const stored = indexed.get(file.fileId)
  return stored !== undefined && attachmentFields.every((key) => stored[key] === file[key])
}

function imageIds(parts, read, indexed) {
  const ids = []
  const texts = []
  for (const value of parts) {
    const part = read(value)
    if (!part) return undefined
    if (part.type === "text") {
      texts.push(part.text)
      continue
    }

    const file = part.attachment
    if (!matchesStored(file, indexed) || ids.includes(file.fileId)) return undefined
    ids.push(file.fileId)
  }
  if (texts.length > 1 && hidden(texts.join(""))) return undefined
  return ids
}

function acpPart(block) {
  if (!publicRecord(block, ["type", "content"]) || block.type !== "content") return undefined
  return directPart(block.content)
}

function textPart(part) {
  if (!publicRecord(part, ["type", "text"]) || !safeText(part.text)) return undefined
  return part
}

function directPart(part) {
  if (part?.type === "text") return textPart(part)
  if (!publicRecord(part, ["type", "data", "mimeType", "attachment"])) return undefined
  if (part.type !== "image" || part.data !== "") return undefined
  if (part.mimeType !== part.attachment?.mimeType) return undefined
  return part
}

function claudePart(part) {
  if (part?.type === "text") return textPart(part)
  if (!publicRecord(part, ["type", "source", "attachment"]) || part.type !== "image")
    return undefined
  const { source } = part
  if (!publicRecord(source, ["type", "media_type", "data"])) return undefined
  if (source.type !== "base64" || source.data !== "") return undefined
  if (source.media_type !== part.attachment?.mimeType) return undefined
  return part
}
