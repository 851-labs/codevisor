import { publicSource } from "./conversation-visibility.mjs"
import { addBotBuilds, iosBuildRows } from "./ios-builds.mjs"
import { pluginSetupRows } from "./plugin-setup-cards.mjs"
import { validId } from "./records.mjs"

const voice = "5ca11ed0-0000-4000-8000-000000000001"
const limit = 32
const tag = "<codevisor-event "
const close = "</codevisor-event>"

function verifiedItems(owner, context) {
  const items = context?.items
  if (!validId(owner.session) || !Array.isArray(items) || items.length > limit) return []
  const ids = new Set()
  const sequences = new Set()
  for (const item of items) {
    if (!validRow(item, owner.session, ids, sequences)) return []
    ids.add(item.id.toLowerCase())
    sequences.add(item.sequence)
  }
  return items
}

export function botTyping(owner, context) {
  if (context?.hasNewer !== false || !publicSource(context)) return false
  const items = verifiedItems(owner, context)
  const tail = items.at(-1)
  return (
    tail?.role === "assistant" &&
    tail.isGenerating === true &&
    tail.phase === "final" &&
    publicSource(tail, "assistant") &&
    items.every((item) => item.sequence <= tail.sequence)
  )
}

export async function botActivity(owner, context, get) {
  const events = botEvents(owner, context)
  const items = verifiedItems(owner, context)
  if (!items.length) return events
  const rows = await iosBuildRows(get, context, owner.session)
  const setups = pluginSetupRows(context, owner.session, owner.server)
  for (const [item, cards] of setups) {
    const at = Date.parse(item.createdAt)
    if (Number.isFinite(at))
      events.push({ at, sequence: item.sequence, message: "setup:" + item.id, setups: cards })
  }
  if (rows.size) return addBotBuilds(events, items, rows)
  return setups.size ? events.toSorted((a, b) => a.at - b.at || a.sequence - b.sequence) : events
}

export function botEvents(owner, context) {
  const events = []
  for (const item of verifiedItems(owner, context)) {
    if (item.origin !== "event" || item.role !== "user" || item.isGenerating) continue
    events.push(...markers(item))
    if (events.length > limit * 2) return []
  }
  return events.toSorted((a, b) => a.at - b.at || a.sequence - b.sequence)
}

function validRow(row, session, ids, sequences) {
  return (
    row?.sessionId === session &&
    validId(row.id) &&
    !ids.has(row.id.toLowerCase()) &&
    Number.isSafeInteger(row.sequence) &&
    row.sequence >= 0 &&
    !sequences.has(row.sequence)
  )
}

function markers(item) {
  if (typeof item.text !== "string" || item.text.length > 65536) return []
  const time = item.createdAt ?? item.startedAt
  const at = typeof time === "string" ? Date.parse(time) : NaN
  const events = []
  let rest = item.text.trim()
  let count = 0
  while (rest) {
    if (!rest.startsWith(tag) || ++count > 32) return []
    const end = rest.indexOf(">", tag.length)
    if (end < 0 || end > 4096) return []
    const attributes = parseHeader(rest.slice(tag.length, end))
    const closing = rest.indexOf(close, end)
    if (!attributes || closing < 0 || rest.slice(end, closing).includes("<codevisor-event"))
      return []
    const marker = summary(attributes)
    if (marker)
      events.push({
        ...marker,
        sequence: item.sequence,
        at: Number.isFinite(at) ? at : Infinity,
        message: "event:" + item.id + ":" + count
      })
    rest = rest.slice(closing + close.length).trimStart()
  }
  return events
}

function parseHeader(text) {
  const part = /([a-z][a-z0-9]*)="([^"<>]*)"(?:\s+|$)/iy
  const fields = Object.create(null)
  while (part.lastIndex < text.length) {
    const found = part.exec(text)
    if (!found || Object.hasOwn(fields, found[1])) return undefined
    fields[found[1]] = found[2]
  }
  return fields
}

function summary(fields) {
  if (fields.type === "bot.created") return { marker: "created" }
  if (fields.type !== "thread.message" || !validId(fields.threadId)) return undefined
  if (Boolean(fields.from) === Boolean(fields.to)) return undefined
  const thread = fields.threadId
  if (!fields.botId && fields.agentId?.toLowerCase() === voice) return { marker: "voice", thread }
  const name = fields.name
    ?.replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&amp;", "&")
    .trim()
  const named = name && name.length <= 128 && !/[\p{C}\p{Zl}\p{Zp}]/u.test(name)
  return { marker: "thread", thread, author: named ? name : "Agent" }
}

export function insertBotEvents(events, lines, messages, clipped) {
  if (!events.length) return lines
  const rows = []
  let index = 0
  let pending
  function append(event) {
    if (event.setups) {
      flush()
      rows.push({ message: event.message, user: false, text: "", setups: event.setups })
      return
    }
    if (event.builds) {
      flush()
      rows.push({ message: event.message, user: false, text: "", builds: event.builds })
      return
    }
    const { marker, thread, author, message } = event
    if (thread && pending?.thread === thread && pending.marker === marker) {
      pending.count++
      pending.author = author
      return
    }
    flush()
    pending = { marker, thread, author, message, count: 1 }
  }
  function flush() {
    if (!pending) return
    const { marker, thread, author, message, count } = pending
    const base = { message, user: false, notice: true, marker }
    const noun = count === 1 ? "message" : "messages"
    if (marker === "created") rows.push({ ...base, text: "Bot created" })
    else if (marker === "voice") rows.push({ ...base, text: count + " voice " + noun, thread })
    else rows.push({ ...base, text: count + " " + noun + " with", author, thread })
    pending = undefined
  }

  for (const [i, line] of lines.entries()) {
    const time = Date.parse(messages[i].createdAt)
    while (events[index]?.at < time) {
      if (i || !clipped) append(events[index])
      index++
    }
    flush()
    rows.push(line)
  }
  for (; index < events.length; index++) append(events[index])
  flush()
  return rows
}
