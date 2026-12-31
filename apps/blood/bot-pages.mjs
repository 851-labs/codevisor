import { randomUUID } from "node:crypto"

import { botRows, botTimeline } from "./bot-history.mjs"

const maxRows = 512
const maxBytes = 2 ** 20

export function saveHistory(home, history) {
  home.history = history
  home.threads = new Set(history.reply.lines.flatMap((line) => (line.thread ? [line.thread] : [])))
  return history.reply
}

function olderPrefix(previous, fresh, more) {
  if (!previous || !more || !fresh.length) return []
  const first = previous.rows.findIndex((row) => row.sequence === fresh[0].sequence)
  if (first <= 0) return []
  const overlap = previous.rows.slice(first)
  if (
    overlap.length > fresh.length ||
    overlap.some(
      (row, i) => row.sequence !== fresh[i].sequence || row.line.message !== fresh[i].line.message
    )
  )
    return []
  return previous.rows.slice(0, first)
}

function validateRows(rows) {
  const ids = new Set()
  for (const { line } of rows) {
    const id = line.message.toLowerCase()
    if (ids.has(id)) throw new Error("Repeated bot message")
    ids.add(id)
  }
}

function windowFor(owner, rows, events, more, metadata, required) {
  validateRows(rows)
  const token = randomUUID()
  const now = new Date()
  const cached = rows.slice(-maxRows).map((row) => ({
    ...row,
    line: { ...row.line, bot_sequence: row.sequence, bot_recall: row.recall }
  }))
  let limited = rows.length > maxRows
  for (;;) {
    const hasMore = limited || more
    const timeline = botTimeline(owner, cached, now, events, hasMore, metadata.following)
    const reply = { ...metadata, ...timeline }
    if (!limited && more && cached.length < maxRows && cached[0].sequence > 1) reply.before = token
    if (Buffer.byteLength(JSON.stringify(reply)) + 1 < maxBytes)
      return { rows: cached, events, before: reply.before, more: hasMore, reply }
    if (cached.length <= required) throw new Error("Bot history exceeds the reader limit")
    limited = true
    cached.shift()
  }
}

export function latestBotPage(owner, fresh, page, events, metadata, previous) {
  const prefix = olderPrefix(previous, fresh, page.hasMore)
  const more = prefix.length ? previous.more : page.hasMore
  return windowFor(
    owner,
    [...prefix, ...fresh],
    events,
    more,
    { ...metadata, following: page.working },
    fresh.length
  )
}

export async function earlierBotPage(owner, previous, get) {
  const before = previous.rows[0].sequence
  const path = "sessions/" + owner.session + "/conversation?limit=32&before=" + before
  const page = await get(path)
  const rows = botRows(owner, page)
  if (!rows.length || rows.at(-1).sequence >= before || (page.hasMore && rows[0].sequence === 1))
    throw new Error("Invalid bot history boundary")
  return windowFor(
    owner,
    [...rows, ...previous.rows],
    previous.events,
    page.hasMore,
    {
      history_request: previous.before,
      bot_scope: previous.reply.bot_scope,
      ...(previous.reply.bot_agents && { bot_agents: previous.reply.bot_agents }),
      cursor: previous.reply.cursor,
      following: previous.reply.following
    },
    previous.rows.length + 1
  )
}
