import { isDeepStrictEqual } from "node:util"

import { verifyPage } from "./bot-history.mjs"
import { verifyBot } from "./bot-roster.mjs"
import { validId } from "./records.mjs"
import { sameAttachments, validAttachments } from "./upload-rules.mjs"

const pageLimit = 32
const olderPageLimit = 6
const fileLimit = 10
const fileNameLimit = 255

export function botAnchor(route, page) {
  const messages = newestFirst(route, page)
  if (route.state !== "active") throw new Error("Inactive bot conversation")

  const owner = Object.freeze({ ...route })
  const positions = messages.map(({ id, sequence }) => [id.toLowerCase(), sequence])
  const baseline = { route: owner, positions: Object.freeze(Object.fromEntries(positions)) }
  const [newest] = messages
  if (!newest) return Object.freeze({ ...baseline, id: null, sequence: 0 })

  const { id, sequence, sender, createdAt, text } = newest
  const attachments = fileSnapshot(newest.attachments)
  return Object.freeze({ ...baseline, id, sequence, sender, createdAt, text, attachments })
}

export async function botEcho(entry, page, older) {
  try {
    const search = startSearch(entry)
    let result = inspectPage(search, page)
    for (let remaining = olderPageLimit; remaining > 0; remaining--) {
      if (result !== "earlier") return result
      if (!canRecover(search, older, remaining)) return "conflict"
      result = inspectPage(search, await older(search.before))
    }
    return result === "earlier" ? "conflict" : result
  } catch {
    return "conflict"
  }
}

function newestFirst(route, page) {
  verifyPage(route, page)
  for (const message of page.messages) verifyFiles(message.attachments)

  const messages = page.messages.toSorted((a, b) => b.sequence - a.sequence)
  const impossible = page.hasMore && messages.at(-1).sequence === 1
  if (impossible) throw new Error("Invalid bot conversation start")
  return messages
}

function verifyFiles(files = []) {
  const bounded = Array.isArray(files) && files.length <= fileLimit
  if (!bounded) throw new Error("Invalid bot attachments")

  const ids = new Set()
  for (const file of files) {
    if (!validReference(file)) throw new Error("Invalid bot attachment")
    ids.add(file.fileId.toLowerCase())
  }
  if (ids.size !== files.length) throw new Error("Duplicate bot attachment")
}

function validReference(file) {
  return (
    validId(file?.fileId) &&
    typeof file.name === "string" &&
    Buffer.byteLength(file.name) <= fileNameLimit &&
    file.name.trim() !== "" &&
    typeof file.mimeType === "string" &&
    /^[a-z\d][\w!#$&^.+-]{0,126}\/[a-z\d][\w!#$&^.+-]{0,126}$/i.test(file.mimeType) &&
    ["file", "image"].includes(file.kind) &&
    Number.isSafeInteger(file.sizeBytes) &&
    file.sizeBytes >= 0
  )
}

function fileSnapshot(attachments = []) {
  const files = attachments.map(({ fileId, name, kind, mimeType, sizeBytes }) =>
    Object.freeze({ fileId, name, kind, mimeType, sizeBytes })
  )
  return Object.freeze(files)
}

function startSearch({ route, anchor, ticket, body }) {
  verifyBot(anchor.route, route)
  if (!validId(ticket)) throw new Error("Invalid bot ticket")
  const key = ticket.toLowerCase()
  const positions = new Map(Object.entries(anchor.positions))
  if (!validAnchor(anchor, positions)) throw new Error("Invalid bot anchor")
  if (positions.has(key)) throw new Error("Bot ticket already in use")

  const first = Math.max(1, anchor.sequence)
  const expected = expectedContent(body, ticket)
  return { anchor, first, positions, ticket, key, expected }
}

function validAnchor({ route, id, sequence }, positions) {
  if (route.state !== "active") return false
  if (sequence === 0) return id === null && positions.size === 0
  return (
    Number.isSafeInteger(sequence) &&
    sequence > 0 &&
    validId(id) &&
    positions.get(id.toLowerCase()) === sequence
  )
}

function expectedContent(body, ticket) {
  if (body === undefined) return undefined
  const original = body?.messageId === ticket && body.clientActionId === ticket
  if (!original) throw new Error("Invalid bot action")
  const { text, attachments = [] } = body
  const valid = typeof text === "string" && validAttachments(attachments)
  if (!valid) throw new Error("Invalid bot prompt")
  const empty = !text.trim() && !attachments.length
  if (empty) throw new Error("Empty bot prompt")
  return { text, attachments: fileSnapshot(attachments) }
}

function inspectPage(search, page) {
  const messages = newestFirst(search.anchor.route, page)
  if (!messages.length) return emptyResult(search)
  if (!continuous(search, messages)) return "conflict"
  if (!messages.every((message) => acceptMessage(search, message))) return "conflict"

  search.before = messages.at(-1).sequence
  if (search.before > search.first) return page.hasMore ? "earlier" : "conflict"
  return search.positions.has(search.key) ? "confirmed" : "missing"
}

function emptyResult({ anchor, before }) {
  const stillEmpty = before === undefined && anchor.sequence === 0
  return stillEmpty ? "missing" : "conflict"
}

function continuous({ first, before }, messages) {
  const newest = messages[0].sequence
  if (newest < first) return false
  const adjacent = before === undefined || newest === before - 1
  if (!adjacent) return false

  for (const [index, message] of messages.entries()) {
    const expected = newest - index
    if (expected < first) break
    if (message.sequence !== expected) return false
  }
  return true
}

function acceptMessage(search, message) {
  const { anchor, positions } = search
  const key = message.id.toLowerCase()
  const previous = positions.get(key)
  const duplicate = previous !== undefined && previous !== message.sequence
  if (duplicate) return false
  positions.set(key, message.sequence)

  if (key === search.key) return userEcho(search, message)
  if (message.sequence !== anchor.sequence) return true
  return (
    message.id === anchor.id &&
    message.createdAt === anchor.createdAt &&
    message.sender === anchor.sender &&
    message.text === anchor.text &&
    isDeepStrictEqual(fileSnapshot(message.attachments), anchor.attachments)
  )
}

function userEcho({ ticket, expected, anchor }, message) {
  return (
    expected !== undefined &&
    message.sequence > anchor.sequence &&
    message.id === ticket &&
    message.sender === "user" &&
    message.text === expected.text &&
    sameAttachments(message.attachments, expected.attachments)
  )
}

function canRecover({ before, first }, older, remaining) {
  return typeof older === "function" && before - first <= remaining * pageLimit
}
