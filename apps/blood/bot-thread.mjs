import { isDeepStrictEqual } from "node:util"

import { validId } from "./records.mjs"
import { unique } from "./workspaces.mjs"

const pageLimit = 32
const messageLimit = 64 * 1024
const sourceLimit = 1024 * 1024
const timestampLimit = 64
const nameLimit = 128
const voiceAgent = "5ca11ed0-0000-4000-8000-000000000001"

export async function readThread(get, owner, id, before) {
  const bot = checkedOwner(owner, id, before)
  const expected = await readParties(get, bot, id)
  const page = await get(messagePath(id, before))
  const current = await readParties(get, bot, id)
  if (!isDeepStrictEqual(expected.participants, current.participants))
    throw new Error("Thread participants changed")

  const { participants } = current
  const names = authors(current, id)
  const messages = verifiedMessages(page, { participants, names }, id, before)
  return { ...header(current.peer, names.peer), messages, hasMore: page.hasMore, participants }
}

function checkedOwner(owner, id, before) {
  const valid = record(owner) && [owner.id, owner.session, owner.server, id].every(validId)
  if (!valid) throw new Error("Invalid bot thread route")
  const validCursor = before === undefined || positiveSequence(before)
  if (!validCursor) throw new Error("Invalid thread cursor")

  return Object.freeze({
    kind: "bot",
    agentId: owner.session,
    botId: owner.id,
    machineId: owner.server
  })
}

function messagePath(id, before) {
  const path = "threads/" + id + "/messages?limit=" + pageLimit
  return before === undefined ? path : path + "&before=" + before
}

async function readParties(get, bot, id) {
  const threads = await get("bots/" + bot.botId + "/threads")
  if (!Array.isArray(threads)) throw new Error("Invalid bot thread list")
  const thread = unique(threads, "threadId").find((entry) => entry.threadId === id)
  if (!record(thread)) throw new Error("Bot thread unavailable")

  const pair = thread.participants
  const twoParties = Array.isArray(pair) && pair.length === 2
  if (!twoParties) throw new Error("Invalid thread participants")
  const sides = pair.map((value) => participant(value, bot))
  const owner = sides.find((side) => side.party === "owner")
  const peer = sides.find((side) => side.party !== "owner")
  if (!owner || !peer) throw new Error("Thread does not belong to this bot")

  const participants = Object.freeze([owner.identity, peer.identity])
  return { participants, owner, peer }
}

function participant(value, bot) {
  if (!validParticipant(value)) throw new Error("Invalid thread participant")
  const { kind, botId, machineId } = value
  const agentId = value.agentId.toLowerCase()
  const sameSession = agentId === bot.agentId.toLowerCase()
  const sameBot = botId?.toLowerCase() === bot.botId.toLowerCase()
  const local = machineId === undefined || machineId === bot.machineId
  const belongs = sameSession && sameBot && local
  if (belongs) return { identity: bot, party: "owner", value }
  const conflict = sameSession || sameBot
  if (conflict) throw new Error("Conflicting thread owner")

  const identity = Object.freeze({
    kind,
    agentId,
    botId: botId ?? null,
    machineId: machineId ?? null
  })
  const voice = kind === "agent" && agentId === voiceAgent
  return { identity, party: voice ? "voice" : "peer", value }
}

function validParticipant(value) {
  if (!record(value)) return false
  const { kind, agentId, botId, machineId, harnessId, name } = value
  if (!validId(agentId) || typeof name !== "string") return false
  if (machineId !== undefined && !validId(machineId)) return false
  if (harnessId !== undefined && typeof harnessId !== "string") return false
  if (kind === "bot") return validId(botId)
  return kind === "agent" && botId === undefined
}

function header(peer, peerName) {
  const { agentId: peerAgentId, botId: peerBotId } = peer.value
  const voice = peer.party === "voice"
  const title = voice ? "Voice chat" : "Thread with " + peerName
  return { title, peerName, peerBotId, peerAgentId, voice }
}

function authors({ owner, peer }, id) {
  const ids = new Set([id])
  for (const { value, identity } of [owner, peer]) {
    ids.add(value.agentId)
    ids.add(value.botId)
    ids.add(identity.agentId)
    ids.add(identity.botId)
    ids.add(identity.machineId)
  }
  const fallback = peer.party === "voice" ? "Voice assistant" : "Agent"
  return {
    owner: authorName(owner.value.name, ids, "Bot"),
    peer: authorName(peer.value.name, ids, fallback)
  }
}

const uuid = /[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/i

function authorName(value, ids, fallback) {
  if (value.length > nameLimit) return fallback
  const name = value.trim()
  const unsafe = !name || /[\p{Cc}\p{Cs}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(name)
  if (unsafe) return fallback

  const includesId = uuid.test(name) || name.split(/[^\w-]+/).some((word) => ids.has(word))
  return includesId ? fallback : name
}

function verifiedMessages(page, thread, id, before) {
  if (!validPage(page)) throw new Error("Invalid thread page")
  const messages = []
  const ids = new Set()
  let bytes = 0
  for (const row of page.messages) {
    const message = verifiedMessage(row, thread, id)
    const key = message.id.toLowerCase()
    if (ids.has(key)) throw new Error("Duplicate thread message")
    ids.add(key)

    const size = Buffer.byteLength(message.text)
    bytes += size
    const oversized = size > messageLimit || bytes > sourceLimit
    if (oversized) throw new Error("Thread page too large")
    messages.push(message)
  }

  const sorted = messages.toSorted((a, b) => a.sequence - b.sequence)
  verifyWindow(sorted, before)
  return sorted
}

function validPage(page) {
  return (
    record(page) &&
    Object.keys(page).every((key) => key === "messages" || key === "hasMore") &&
    typeof page.hasMore === "boolean" &&
    Array.isArray(page.messages) &&
    page.messages.length <= pageLimit &&
    (!page.hasMore || page.messages.length > 0)
  )
}

function verifyWindow(messages, before) {
  const continuous = messages.every(
    (message, index) => index === 0 || message.sequence === messages[index - 1].sequence + 1
  )
  const adjacent = before === undefined || messages.at(-1)?.sequence === before - 1
  if (!continuous || !adjacent) throw new Error("Invalid thread sequence")
}

const messageFields = new Set(["id", "threadId", "sequence", "from", "text", "createdAt"])

function verifiedMessage(row, thread, threadId) {
  const belongs =
    record(row) &&
    row.threadId === threadId &&
    Object.keys(row).every((key) => messageFields.has(key))
  if (!belongs) throw new Error("Unexpected thread message source")

  const { id, sequence, text, createdAt } = row
  const identified = validId(id) && positiveSequence(sequence)
  if (!identified) throw new Error("Invalid thread message identity")
  if (!validTime(createdAt)) throw new Error("Invalid thread message timestamp")
  if (!validText(text)) throw new Error("Invalid thread message text")

  const [owner, peer] = thread.participants
  const { identity, party } = participant(row.from, owner)
  const member = party === "owner" || isDeepStrictEqual(identity, peer)
  if (!member) throw new Error("Unknown thread sender")
  const author = party === "owner" ? thread.names.owner : thread.names.peer
  return { id, sequence, text, createdAt, author, party }
}

function record(value) {
  if (value === null || typeof value !== "object") return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function positiveSequence(value) {
  return Number.isSafeInteger(value) && value > 0
}

function validText(value) {
  return (
    typeof value === "string" &&
    value.length <= messageLimit &&
    value.trim() !== "" &&
    !/[\p{Cc}\p{Cs}]/u.test(value.replace(/[\r\n\t]/g, ""))
  )
}

const timestamp = /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/

function validTime(value) {
  if (typeof value !== "string" || value.length > timestampLimit) return false
  const day = timestamp.exec(value)?.[1]
  if (!day || !Number.isFinite(Date.parse(value))) return false
  return new Date(day).toISOString().startsWith(day)
}

export async function threadRevision(get, page) {
  const data = await get("threads/" + page.id + "/messages?limit=1")
  const names = { owner: "", peer: "" }
  const rows = verifiedMessages(data, { participants: page.participants, names }, page.id)
  if (rows.length > 1) throw new Error("Unexpected thread revision page")
  const latest = rows[0]
  const cursor = latest?.sequence ?? 0
  if (
    cursor < page.cursor ||
    (cursor && cursor === page.cursor && latest.id !== page.rows.at(-1).line.message)
  )
    throw new Error("Thread revision changed")
  return cursor
}
