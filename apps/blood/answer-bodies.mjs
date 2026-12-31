import { createHash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { publicSource, textField } from "./conversation-visibility.mjs"
import {
  oversizeNotice,
  publicSnapshot,
  readablePreview,
  verifiedSession
} from "./conversation.mjs"
import { isMessageUuid } from "./quote-tags.mjs"
import { validId } from "./records.mjs"

const blockSize = 8192
const previewSize = 24_000
const maxUnits = 128 * 1024
const maxReads = 64
const chunkKeys = new Set(["revision", "encoding", "position", "nextPosition", "text"])
const ownership = [
  "agentSessionId",
  "harnessId",
  "harnessAccountId",
  "checkoutId",
  "cwd",
  "archivedAt",
  "isArchived"
]

function revision(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function source(page, index, earlier) {
  const item = page.items[index]
  if (item?.role !== "assistant" || item.isGenerating !== false) return undefined
  if (typeof item.text !== "string" || item.text.length < previewSize - 1) return undefined
  const field = textField(item)
  if (!field || !Number.isSafeInteger(field.sizeBytes) || field.sizeBytes % 2) return undefined
  const units = field.sizeBytes / 2
  if (units <= item.text.length || units < previewSize) return undefined
  if (item.sessionId !== page.session.id || !isMessageUuid(item.id) || !revision(item.sequence))
    return undefined
  if (!revision(item.textRevision) || !revision(field.generation ?? field.revision))
    return undefined
  if (!readablePreview(item) || !publicSnapshot(page, index)) return undefined
  if (
    page.items.some(
      (other, at) =>
        at !== index &&
        (other.sequence === item.sequence ||
          (typeof other.id === "string" && other.id.toLowerCase() === item.id.toLowerCase()))
    )
  )
    return undefined
  const key = item.textResource.entryKey
  if (!key.isWellFormed() || key.length > 2048 || /\p{Cc}/u.test(key)) return undefined
  const max = Math.ceil(units / (blockSize - 1))
  const min = Math.ceil(units / blockSize)
  if (
    field.pageCount !== undefined &&
    (!revision(field.pageCount) || field.pageCount < min || field.pageCount > max)
  )
    return undefined
  if (units > maxUnits) {
    if (!earlier && page.conversation === undefined) return undefined
    return oversizeSource(item, field)
  }
  return { units, key, revision: field.generation ?? field.revision, count: field.pageCount, max }
}

function oversizeSource(item, field) {
  if (item.text.length !== previewSize || !revision(item.revision)) return undefined
  if (item.textPosition !== undefined && !revision(item.textPosition)) return undefined
  if (item.textGeneration === null || field.generation === null) return undefined
  if (item.textResource.entryKey.startsWith("message::") && !item.messageId?.trim())
    return undefined

  const notice = oversizeNotice(item.text)
  return notice ? { notice } : undefined
}

function matches(chunk, info, position) {
  return (
    chunk &&
    chunk.encoding === "text" &&
    chunk.position === position &&
    chunk.revision === info.revision &&
    typeof chunk.text === "string" &&
    chunk.text.length > 0 &&
    chunk.text.length <= blockSize &&
    chunk.text.isWellFormed() &&
    Object.keys(chunk).every((key) => chunkKeys.has(key))
  )
}

export async function readBody(item, info, read, budget) {
  const path =
    "sessions/" +
    item.sessionId +
    "/transcript/" +
    item.id +
    "/body?key=" +
    encodeURIComponent(info.key) +
    "&field=text&position="
  let text = ""
  for (let position = 0; position < info.max; position++) {
    if (budget.left === 0 || budget.signal.aborted) return undefined
    budget.left--
    const chunk = await read(path + position, budget.signal)
    if (!matches(chunk, info, position)) return undefined
    text += chunk.text
    if (text.length > info.units) return undefined
    if (text.length <= item.text.length ? !item.text.startsWith(text) : !text.startsWith(item.text))
      return undefined
    if (chunk.nextPosition === undefined) {
      if (info.count !== undefined && position + 1 !== info.count) return undefined
      if (item.text.length < previewSize && !(text.codePointAt(item.text.length) > 0xffff))
        return undefined
      return text.length === info.units ? text : undefined
    }
    if (
      chunk.nextPosition !== position + 1 ||
      chunk.text.length < blockSize - 1 ||
      text.length === info.units
    )
      return undefined
  }
  return undefined
}

export function transcriptFingerprint(item) {
  return createHash("sha256").update(JSON.stringify(item)).digest("hex")
}

export function visibleBodies(bodies, lines) {
  const answers = new Map()
  if (!bodies) return answers
  for (const [item, text] of bodies) {
    if (typeof text !== "string" || !text) continue
    if (!revision(item.textGeneration) || !revision(item.revision)) continue
    if (!lines.some((line) => line.position === item.sequence && line.text === text)) continue
    answers.set(item.id, { stamp: transcriptFingerprint(item), text })
  }
  return answers
}

export async function answerBodies(page, read, confirm, { earlier = false, recent } = {}) {
  if (!validId(page.session.id) || !revision(page.eventCursor) || !publicSource(page))
    return undefined
  const result = new Map()
  let budget
  for (let index = page.items.length - 1; index >= Math.max(0, page.items.length - 32); index--) {
    const info = source(page, index, earlier)
    if (!info) continue
    const item = page.items[index]
    if (info.notice) {
      result.set(item, info.notice)
      continue
    }
    const known = recent?.get(item.id)
    if (known && known.stamp === transcriptFingerprint(item)) {
      result.set(item, known.text)
      continue
    }
    budget ??= { left: maxReads, signal: AbortSignal.timeout(7000) }
    if (budget.left < (info.count ?? info.max)) {
      result.set(item, null)
      break
    }
    const text = await readBody(item, info, read, budget)
    if (!text && earlier) throw new Error("Earlier answer unavailable")
    if (text) result.set(item, text)
  }
  if (result.size === 0) return undefined
  if (!budget) return result
  const latest = await confirm()
  const session = verifiedSession(page.session, latest)
  if (
    ownership.some((key) => session[key] !== page.session[key]) ||
    !revision(latest.eventCursor) ||
    latest.eventCursor < page.eventCursor
  )
    throw new Error("Answer ownership changed")
  for (const [item, text] of result) {
    if (text === null) continue
    const index = latest.items.findIndex((row) => row.id === item.id)
    const unchanged = index >= 0 && isDeepStrictEqual(latest.items[index], item)
    if (!unchanged || !source(latest, index, earlier)) {
      if (earlier) throw new Error("Earlier answer changed")
      result.delete(item)
    }
  }
  return result
}
