import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { botRows, botStamp, momentGap } from "./bot-history.mjs"
import { portrait } from "./mascots.mjs"

const limit = 512
const budget = 2 ** 20

function pageRows(owner, source) {
  const messages = source.messages.map((row) => ({
    id: row.id,
    sequence: row.sequence,
    sessionId: owner.session,
    sender: row.party === "voice" ? "user" : "bot",
    text: row.text,
    createdAt: row.createdAt
  }))
  const rows = botRows(owner, { messages, hasMore: false, working: false })
  return rows.map((row, index) => {
    const { author, party } = source.messages[index]
    return {
      ...row,
      line: { ...row.line, author: row.line.user ? "" : author, party }
    }
  })
}

function joinPages(fresh, more, previous, earlier) {
  if (!previous) return { rows: fresh, more }
  if (earlier) {
    if (!fresh.length || fresh.at(-1).sequence + 1 !== previous.rows[0]?.sequence)
      throw new Error("Missing thread history")
    return { rows: [...fresh, ...previous.rows], more }
  }
  if ((fresh.at(-1)?.sequence ?? 0) < previous.cursor) throw new Error("Thread sequence regressed")
  if (!fresh.length || !previous.rows.length) return { rows: fresh, more }
  const start = fresh[0].sequence
  for (const prior of previous.rows) {
    if (prior.sequence < start) continue
    const next = fresh[prior.sequence - start]
    if (
      !next ||
      prior.createdAt !== next.createdAt ||
      prior.line.message !== next.line.message ||
      prior.line.party !== next.line.party ||
      prior.line.text !== next.line.text
    )
      throw new Error("Thread message changed")
  }
  if (!more || start > previous.cursor + 1) return { rows: fresh, more }
  const prefix = previous.rows.filter((row) => row.sequence < start)
  return { rows: [...prefix, ...fresh], more: prefix.length ? previous.more : more }
}

function stamped(rows) {
  const now = new Date()
  return rows.map(({ line, createdAt }, i) => {
    const sent = new Date(createdAt)
    if (!i || sent.getTime() - Date.parse(rows[i - 1].createdAt) > momentGap)
      return { ...line, stamp: botStamp(sent, now) }
    return line
  })
}

export async function threadReply(owner, id, source, directory, previous, earlier) {
  const { participants } = source
  if (previous && !isDeepStrictEqual(previous.participants, participants))
    throw new Error("Thread participants changed")
  const fresh = pageRows(owner, source)
  const joined = joinPages(fresh, source.hasMore, previous, earlier)
  if (
    new Set(joined.rows.map(({ line }) => line.message.toLowerCase())).size !== joined.rows.length
  )
    throw new Error("Invalid thread history window")
  const scope = previous?.scope ?? randomUUID()
  const cursor = joined.rows.at(-1)?.sequence ?? 0
  const header = await threadHeader(owner, source, directory)
  const required = earlier ? previous.rows.length + 1 : fresh.length
  const rows = joined.rows.slice(-limit)
  while (rows.length >= required) {
    const limited = joined.rows.length > rows.length
    const before = !limited && joined.more && rows.length < limit ? String(rows[0].sequence) : ""
    const reply = {
      route: "bot:" + owner.id + ":" + id,
      ok: true,
      cursor,
      bot_scope: scope,
      before,
      lines: stamped(rows),
      truncated: limited || (joined.more && !before) || rows.some((row) => row.clipped),
      ...header
    }
    if (Buffer.byteLength(JSON.stringify(reply)) + 1 < budget)
      return {
        reply,
        page: { id, before, participants, rows, cursor, scope, more: joined.more || limited }
      }
    if (!rows.length) break
    rows.shift()
  }
  throw new Error("Thread too large")
}

async function threadHeader(owner, source, directory) {
  if (source.voice) return { thread_title: "Voice chat" }
  const row = directory.rows.find((r) => r.id === owner.id)
  const bot = directory.bots.find((b) => b.id === owner.id)
  const peer = directory.routes.get(source.peerBotId)
  const companion =
    peer &&
    peer.session === source.peerAgentId &&
    (!source.participants[1].machineId || source.participants[1].machineId === owner.server)
      ? directory.bots.find((b) => b.id === peer.id)
      : undefined
  const [left, right] = await Promise.all([
    portrait(bot?.mascot).catch(() => undefined),
    portrait(companion?.mascot).catch(() => undefined)
  ])
  return {
    thread_title: row.name + " & " + source.peerName,
    portrait: left,
    peer_portrait: right
  }
}
