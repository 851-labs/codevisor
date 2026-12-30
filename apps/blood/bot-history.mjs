import { insertBotEvents } from "./bot-events.mjs"
import { projectTables } from "./markdown-table.mjs"
import { validId } from "./records.mjs"

export function botHistory(route, page, now = new Date(), events = []) {
  const rows = botRows(route, page)
  const reply = botTimeline(route, rows, now, events, page.hasMore, page.working)
  if (Buffer.byteLength(JSON.stringify(reply)) + 1 >= readerLimit)
    throw new Error("Bot history exceeds the reader limit")
  return reply
}

export function botRows(route, page) {
  verifyPage(route, page)
  return page.messages
    .toSorted((a, b) => a.sequence - b.sequence)
    .map((message) => ({
      source: message,
      sequence: message.sequence,
      createdAt: message.createdAt,
      ...botRowContent(message)
    }))
}

function botRowContent(message) {
  const content = projectLine(message)
  if (
    message.sender === "user" &&
    !content.clipped &&
    !message.attachments?.length &&
    content.line.text === message.text.replace(/\r\n?/g, "\n")
  )
    content.recall = true
  return content
}

export function botTimeline(route, rows, now, events, hasMore, following) {
  const messages = rows.map(({ line, createdAt }, index) => {
    const sent = new Date(createdAt)
    if (!index || sent.getTime() - Date.parse(rows[index - 1].createdAt) > momentGap)
      return { ...line, stamp: botStamp(sent, now) }
    return line
  })
  const lines = insertBotEvents(events, messages, rows, hasMore)
  const truncated = hasMore || rows.some((row) => row.clipped)
  return { route: "bot:" + route.id, ok: true, lines, following, truncated }
}

export const momentGap = 15 * 60 * 1000
const time = new Intl.DateTimeFormat(undefined, { timeStyle: "short" })
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" })

export function botStamp(sent, now = new Date()) {
  if (sent.toDateString() === now.toDateString()) return "Today " + time.format(sent)
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (sent.toDateString() === yesterday.toDateString()) return "Yesterday " + time.format(sent)
  return dateTime.format(sent)
}

const pageLimit = 32
const sourceLimit = 1024 * 1024
const messageLimit = 64 * 1024
const previewLimit = 8 * 1024
const readerLimit = 2 ** 20
const fileLimit = 10
const nameLimit = 255
const timestampLimit = 64
const identities = {
  botId: "id",
  sessionId: "session",
  workspaceId: "workspace",
  projectId: "project",
  serverId: "server"
}
const pageFields = ["messages", "working", "hasMore"]
const messageFields = ["id", "sequence", "sender", "text", "attachments", "createdAt"]

export function verifyPage(route, page) {
  if (!validRoute(route)) throw new Error("Invalid bot route")
  if (!matchesRoute(route, page, pageFields)) throw new Error("Unexpected bot conversation source")
  if (!validWindow(page)) throw new Error("Invalid bot conversation")

  const ids = new Set()
  const sequences = new Set()
  let bytes = 0
  for (const message of page.messages) {
    verifyMessage(route, message)
    const id = message.id.toLowerCase()
    const duplicate = ids.has(id) || sequences.has(message.sequence)
    if (duplicate) throw new Error("Duplicate bot message")
    ids.add(id)
    sequences.add(message.sequence)

    const size = Buffer.byteLength(message.text)
    bytes += size
    const oversized = size > messageLimit || bytes > sourceLimit
    if (oversized) throw new Error("Bot conversation too large")
  }
}

function record(value) {
  if (value === null || typeof value !== "object") return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function validRoute(route) {
  return record(route) && Object.values(identities).every((key) => validId(route[key]))
}

function matchesRoute(route, value, fields) {
  if (!record(value)) return false
  return Object.keys(value).every((key) => {
    if (fields.includes(key)) return true
    return Object.hasOwn(identities, key) && value[key] === route[identities[key]]
  })
}

function validWindow({ messages, working, hasMore }) {
  return (
    Array.isArray(messages) &&
    messages.length <= pageLimit &&
    typeof working === "boolean" &&
    typeof hasMore === "boolean" &&
    (!hasMore || messages.length > 0)
  )
}

function verifyMessage(route, message) {
  const belongs = matchesRoute(route, message, messageFields) && message.sessionId === route.session
  if (!belongs) throw new Error("Unexpected bot message source")
  if (!validMessageIdentity(message)) throw new Error("Invalid bot message identity")
  if (!["user", "bot", "notice"].includes(message.sender)) throw new Error("Invalid bot sender")
  if (!validTime(message.createdAt)) throw new Error("Invalid bot message timestamp")
  if (typeof message.text !== "string") throw new Error("Invalid bot message text")
  if (message.text.length > messageLimit) throw new Error("Bot message too large")
}

function validMessageIdentity({ id, sequence }) {
  return validId(id) && Number.isSafeInteger(sequence) && sequence > 0
}

const timestamp = /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/

function validTime(value) {
  if (typeof value !== "string" || value.length > timestampLimit) return false
  const day = timestamp.exec(value)?.[1]
  if (!day || !Number.isFinite(Date.parse(value))) return false
  return new Date(day).toISOString().startsWith(day)
}

function verifiedFileIds(files) {
  const validCount = Array.isArray(files) && files.length <= fileLimit
  if (!validCount) throw new Error("Invalid bot attachments")

  const ids = new Set()
  for (const file of files) {
    if (!validFile(file)) throw new Error("Invalid bot attachment")
    const id = file.fileId.toLowerCase()
    if (ids.has(id)) throw new Error("Duplicate bot attachment")
    ids.add(id)
  }
  return ids
}

function validFile(file) {
  return (
    record(file) &&
    validId(file.fileId) &&
    validName(file.name) &&
    ["file", "image"].includes(file.kind) &&
    typeof file.mimeType === "string" &&
    /^[a-z\d][\w!#$&^.+-]{0,126}\/[a-z\d][\w!#$&^.+-]{0,126}$/i.test(file.mimeType) &&
    Number.isSafeInteger(file.sizeBytes) &&
    file.sizeBytes >= 0
  )
}

function validName(name) {
  return (
    typeof name === "string" &&
    Buffer.byteLength(name) <= nameLimit &&
    !/^\.*$/.test(name.trim()) &&
    !/[\\/:<>\p{Cc}\p{Cs}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(name)
  )
}

function projectLine({ id, sender, text: raw, attachments = [] }) {
  const fileIds = verifiedFileIds(attachments)
  const text = readableText(raw, fileIds, sender)
  const line = { user: sender === "user", text: preview(text), message: id }
  if (sender === "notice") line.notice = true
  if (attachments.length) line.files = attachments.map(({ name }) => fileLabel(name, fileIds))

  const empty = !line.text && !line.files
  if (empty) throw new Error("Empty bot message")
  return { line, clipped: line.text !== text }
}

function fileLabel(name, fileIds) {
  return { id: "", name: withoutIds(name, fileIds), image: false }
}

const quote =
  /<codevisor-quote role="(?:user|assistant)" message="[^"<>]+"(?: sent="[^"<>]+")?>(.*?)<\/codevisor-quote>/gsu
const link = /!?\[([^[\]\n]*)\]\(((?:[^()\n]|\([^()\n]*\))*)\)/gu
const address =
  /<?\b(?:[a-z][\w+.-]{0,31}:\/\/|www\.|mailto:|file:|data:|tel:|codevisor:)[^\s<>“”"]+>?/giu
const uuid = /[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/gi
const attachmentOrigin = "https://attachments.codevisor.invalid/"

function readableText(raw, fileIds, sender) {
  const source = raw.replace(/\r\n?/g, "\n")
  if (/[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(source.replace(/[\n\t]/g, "")))
    throw new Error("Invalid bot message characters")

  const quoted = source.replace(quote, quoteText)
  if (/<\/?codevisor-/i.test(quoted)) throw new Error("Invalid bot message markup")

  const notice = sender === "notice"
  const framed = sender === "bot" ? frameImageTables(quoted, fileIds) : quoted
  const text = readableLinks(framed, fileIds)
    .replace(address, (value) => (notice ? addressLabel(value) : plainAddress(value)))
    .trim()
  if (text.includes("](")) throw new Error("Invalid bot message link")
  return withoutIds(notice ? text.replace(uuid, "…") : text, fileIds)
}

function frameImageTables(text, fileIds) {
  if (!fileIds.size || !text.includes("![") || !text.includes("|")) return text

  let emptied = false
  const framed = projectTables(text, (cell) => {
    if (!cell.startsWith("![") || readableLinks(cell, fileIds).trim()) return cell
    emptied = true
    return ""
  })
  return emptied ? framed : text
}

function readableLinks(text, fileIds) {
  return text.replace(link, (markup, label, target) => {
    if (markup.startsWith("!") && embeddedFile(target, fileIds)) return ""
    return label || "Link"
  })
}

function quoteText(_, body) {
  const words = body.trim()
  if (!words) throw new Error("Empty bot message quote")
  return "“" + words + "”"
}

function plainAddress(value) {
  if (/^https?:\/\//i.test(value) && !value.toLowerCase().startsWith(attachmentOrigin)) return value
  return addressLabel(value)
}

function addressLabel(value) {
  let end = value.length
  while (".,!?;:)]}".includes(value[end - 1])) end--
  return "Link" + value.slice(end)
}

function embeddedFile(target, fileIds) {
  if (!target.startsWith(attachmentOrigin)) return false
  const id = target.slice(attachmentOrigin.length).split("?", 1)[0]
  return fileIds.has(id.toLowerCase())
}

function withoutIds(text, fileIds) {
  if (!fileIds.size) return text
  return text.replace(/[\w-]+/g, (word) => (fileIds.has(word.toLowerCase()) ? "…" : word))
}

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" })

function preview(text) {
  if (Buffer.byteLength(text) <= previewLimit) return text

  let remaining = previewLimit - Buffer.byteLength("…")
  for (const { segment, index } of graphemes.segment(text)) {
    remaining -= Buffer.byteLength(segment)
    if (remaining < 0) return text.slice(0, index) + "…"
  }
  return text
}
