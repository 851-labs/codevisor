import { isDeepStrictEqual } from "node:util"

import { botHistory, momentGap } from "./bot-history.mjs"
import { portrait } from "./mascots.mjs"

export async function threadReply(owner, id, source, directory, previous) {
  if (previous && !isDeepStrictEqual(previous.participants, source.participants))
    throw new Error("Thread participants changed")
  const header = await threadHeader(owner, source, directory)
  const messages = source.messages.map((row) => ({
    id: row.id,
    sequence: row.sequence,
    sessionId: owner.session,
    sender: row.party === "voice" ? "user" : "bot",
    text: row.text,
    createdAt: row.createdAt
  }))
  const chunk = botHistory(owner, { messages, hasMore: false, working: false })
  const rows = chunk.lines.map((line, index) => {
    const row = source.messages[index]
    return {
      ...line,
      author: line.user ? "" : row.author,
      party: row.party,
      sent: Date.parse(row.createdAt)
    }
  })
  if (previous) {
    if (!rows.length) throw new Error("Missing thread history")
    const [first, ...rest] = previous.rows
    const keepStamp = first.sent - rows.at(-1).sent > momentGap
    rows.push(keepStamp ? first : { ...first, stamp: "" }, ...rest)
  }
  if (
    rows.length > 512 ||
    new Set(rows.map((row) => row.message.toLowerCase())).size !== rows.length
  )
    throw new Error("Invalid thread history window")
  const before = source.hasMore ? String(source.messages[0].sequence) : ""
  const lines = rows.map(({ sent: _sent, ...line }) => line)
  const truncated = Boolean(chunk.truncated || previous?.truncated)
  const reply = {
    route: "bot:" + owner.id + ":" + id,
    ok: true,
    before,
    lines,
    truncated,
    ...header
  }
  if (Buffer.byteLength(JSON.stringify(reply)) + 1 >= 2 ** 20) throw new Error("Thread too large")
  const page = { id, before, participants: source.participants, rows, truncated }
  return { reply, page }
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
