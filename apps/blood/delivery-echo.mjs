import { accepted } from "./delivery-rules.mjs"
import { sameAttachments } from "./upload-rules.mjs"

export function echoed(item, session, ticket) {
  return (
    item?.role === "user" &&
    item.messageId === ticket &&
    item.sessionId === session &&
    item.origin == null &&
    unattributed(item)
  )
}

export function validReceipt(receipt, { route, ticket, body }) {
  if (!accepted(receipt, route.id, ticket)) return false
  if (!sameAction(receipt, body)) return false
  if (receipt.text !== undefined && receipt.text !== body.text) return false
  return receipt.attachments === undefined || sameAttachments(receipt.attachments, body.attachments)
}

export function promptEcho(entry, page, queue = []) {
  if (page.session?.id !== entry.route.id || !Array.isArray(page.items)) return "conflict"
  const message = transcriptEcho(entry, page)
  if (message === "conflict") return message

  let queued = false
  for (const rows of [page.promptQueue, queue]) {
    if (!Array.isArray(rows)) return "conflict"
    const matches = rows.filter((row) => refersTo(row?.id, entry.ticket))
    if (!matches.length) continue
    if (message !== "missing" || matches.length !== 1 || !queuedEcho(matches[0], entry))
      return "conflict"
    queued = true
  }
  return queued ? "queued" : message
}

export function recordedPrompt(entry, page, first) {
  const echo = transcriptEcho(entry, page, first)
  if (echo !== "conflict" || !entry.body) return echo
  const item = page.items.find((row) => row?.messageId === entry.ticket)
  if (
    !item ||
    !Number.isSafeInteger(item.sequence) ||
    item.sequence <= (entry.tail?.sequence ?? -1) ||
    typeof item.text !== "string" ||
    item.isGenerating !== false ||
    !item.id
  )
    return echo
  const body = editedBody(entry, item)
  return body && transcriptEcho({ ...entry, body }, page, first) === "confirmed" ? "edited" : echo
}

export function editedBody(entry, item) {
  const { text, attachments } = item
  if (typeof text !== "string" || (!text.trim() && !attachments?.length)) return undefined
  if (!sameAction(item, entry.body) || (attachments != null && !Array.isArray(attachments)))
    return undefined
  if (text === entry.body.text && sameAttachments(attachments, entry.body.attachments))
    return undefined
  for (const ref of attachments ?? []) {
    const previous = entry.body.attachments?.find((file) => file.fileId === ref?.fileId)
    if (previous && !sameAttachments([previous], [ref])) return undefined
  }
  return { ...entry.body, text, attachments }
}

export async function priorEcho(entry, detail, older) {
  const first = (entry.tail?.sequence ?? -1) + 1
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(detail.eventCursor))
    return { status: "conflict" }
  let before = Number(detail.nextBefore)
  let cursor = detail.eventCursor
  for (let i = 0; i < 6 && Number.isSafeInteger(before) && before > first; i++) {
    const page = await older(before)
    if (!validHistory(page, entry.route.id, cursor, before)) return { status: "conflict" }
    const echo = recordedPrompt(entry, page, first)
    if (echo !== "missing") return { status: echo, cursor: page.eventCursor }
    if (Number(page.nextBefore) !== page.items[0].sequence) break
    cursor = page.eventCursor
    before = page.items[0].sequence
  }
  return { status: "missing" }
}

function refersTo(id, ticket) {
  return typeof id === "string" && id.toLowerCase() === ticket.toLowerCase()
}

function unattributed(item) {
  return item.attribution == null && item.sentByAgentId == null && item.sentByAgentMachineId == null
}

function sameAction(item, body) {
  return (
    (item.messageId === undefined || item.messageId === body.messageId) &&
    (item.clientActionId === undefined || item.clientActionId === body.clientActionId)
  )
}

function samePrompt(item, body) {
  return (
    body &&
    sameAction(item, body) &&
    item.text === body.text &&
    sameAttachments(item.attachments, body.attachments)
  )
}

function queuedEcho(item, { route, ticket, body }) {
  return (
    item.id === ticket &&
    item.sessionId === route.id &&
    (item.origin == null || item.origin === "user") &&
    (item.role === undefined || item.role === "user") &&
    item.clientId == null &&
    unattributed(item) &&
    samePrompt(item, body)
  )
}

function transcriptEcho(entry, { items, conversation = [] }, first) {
  if (!Array.isArray(conversation)) return "conflict"
  const { route, ticket, body } = entry
  const matches = (row) => refersTo(row?.messageId, ticket)
  const messages = items.filter(matches)
  const [item] = messages
  const copies = conversation.filter((row) => matches(row) || (item?.id && row?.id === item.id))
  if (!messages.length && !copies.length) return "missing"
  if (messages.length !== 1 || copies.length > 1) return "conflict"

  if (first !== undefined && item.sequence < first) return "conflict"
  if (!echoed(item, route.id, ticket) || !samePrompt(item, body)) return "conflict"
  if (copies.length && !sameConversationItem(copies[0], item, body)) return "conflict"
  return "confirmed"
}

function sameConversationItem(copy, item, body) {
  return (
    copy.id === item.id &&
    (copy.sessionId === undefined || copy.sessionId === item.sessionId) &&
    copy.role === item.role &&
    copy.origin == null &&
    unattributed(copy) &&
    samePrompt(copy, body)
  )
}

export function validHistory(page, session, cursor, before) {
  if (
    !Number.isSafeInteger(page?.eventCursor) ||
    page.eventCursor < cursor ||
    !Array.isArray(page.items) ||
    !page.items.length ||
    page.items.length > 64
  )
    return false
  let previous = -1
  for (const item of page.items) {
    if (
      item?.sessionId !== session ||
      !Number.isSafeInteger(item.sequence) ||
      item.sequence <= previous ||
      item.sequence >= before
    )
      return false
    previous = item.sequence
  }
  return true
}
