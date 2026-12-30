import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { botAnchor, botEcho } from "./bot-echo.mjs"
import { BotQuotes } from "./bot-quotes.mjs"
import { projectBots, verifyBot } from "./bot-roster.mjs"
import { promptEcho } from "./delivery-echo.mjs"
import {
  activeChat,
  available,
  botDestination,
  checkoutIdentity,
  unblocked
} from "./delivery-rules.mjs"
import { validId } from "./records.mjs"

export function directoryEditors(routes, previous) {
  const editors = new Map()
  for (const [id, route] of routes) {
    if (route.state !== "active") continue
    const editor = previous.get(id)
    if (isDeepStrictEqual(editor?.route, route)) editors.set(id, editor)
    else
      editors.set(id, {
        route,
        token: randomUUID(),
        notice: "bot:" + randomUUID(),
        quotes: new BotQuotes()
      })
  }
  return editors
}

export function issueBotPrompt({ token, route, quotes }, listing, page, get, verify) {
  try {
    if (!validId(token) || typeof get !== "function" || typeof verify !== "function")
      return undefined
    const target = destination(route, listing)
    if (!target) return undefined
    return {
      route,
      target,
      checkout: checkoutIdentity(target.route.root),
      ticket: randomUUID(),
      anchor: botAnchor(route, page),
      bot: { token, get, verify, quotes, home: listing.bots.find((row) => row?.id === route.id) }
    }
  } catch {
    return undefined
  }
}

export function readBotEcho(entry, page, get = entry.bot.get) {
  const path = "sessions/" + entry.route.session + "/conversation?limit=32&before="
  return botEcho(entry, page, (before) => get(path + before))
}

export async function inspectBotOffers(seed, page, entries, previous) {
  const { get, verify } = seed.bot
  const path = "sessions/" + seed.route.session
  const older = sharedReads(get)
  const [detail, queue, echoes] = await Promise.all([
    get(path),
    get(path + "/queue"),
    Promise.all(entries.map((entry) => readBotEcho(entry, page, older)))
  ])
  if (!validSnapshot(detail, queue)) return undefined
  const listing = await verify()
  if (!unchanged(seed, listing, detail)) {
    if (!priorSession(seed, previous, detail) || !unchanged(seed, listing)) return undefined
  }

  return entries.map((entry, index) => {
    const prompt = sessionEcho(entry, detail, queue)
    if (prompt === "conflict") return "conflict"
    if (echoes[index] !== "missing") return echoes[index]
    return prompt === "missing" ? "missing" : "accepted"
  })
}

export async function checkBotPrompt(entry) {
  const { get, verify } = entry.bot
  const path = "sessions/" + entry.route.session
  if (!unchanged(entry, await verify())) return "conflict"
  const [detail, queue, page] = await Promise.all([
    get(path),
    get(path + "/queue"),
    get(path + "/conversation?limit=32")
  ])
  if (!validSnapshot(detail, queue)) return "conflict"
  const prompt = sessionEcho(entry, detail, queue)
  if (prompt === "conflict") return "conflict"
  const seen = await readBotEcho(entry, page)
  if (seen === "conflict") return "conflict"
  const listing = await verify()
  if (!unchanged(entry, listing, detail)) return "conflict"
  return seen === "confirmed" ? seen : prompt
}

export function validateBotPost(entry, detail, { navigation, queue, bots }) {
  const listing = { navigation, bots: bots ?? [entry.bot.home] }
  if (!validSnapshot(detail, queue) || !unchanged(entry, listing, detail))
    throw new Error("Bot conversation changed")
  if (sessionEcho(entry, detail, queue) !== "missing") throw new Error("Message already present")
}

function priorSession(seed, previous, detail) {
  if (!previous || previous.token === seed.bot.token) return false
  const { session } = detail
  const { route, agent, harness, account, settings } = seed.target
  const prior = previous.target.route
  return (
    prior.createdAt !== route.createdAt &&
    isDeepStrictEqual({ ...prior, createdAt: route.createdAt }, route) &&
    isDeepStrictEqual(previous.checkout, seed.checkout) &&
    available(detail) &&
    unblocked(detail) &&
    detail.hasNewer === false &&
    activeChat(prior, { id: prior.checkout }, session) &&
    session.agentSessionId === agent &&
    session.harnessId === harness &&
    session.harnessAccountId === account &&
    isDeepStrictEqual(session.configSelections ?? {}, settings)
  )
}

function destination(route, { bots, navigation }, detail) {
  const info = { kind: "local", id: route.server, machineId: route.machine }
  verifyBot(route, projectBots(info, navigation, bots).routes.get(route.id))
  const target = botDestination(route, { bots, navigation }, detail)
  if (validId(target?.account)) return target
  return undefined
}

function unchanged(entry, listing, detail) {
  const target = destination(entry.route, listing, detail)
  if (!target || !isDeepStrictEqual(target, entry.target)) return false
  return isDeepStrictEqual(checkoutIdentity(target.route.root), entry.checkout)
}

function validSnapshot(detail, queue) {
  return (
    validId(detail?.session?.id) &&
    Array.isArray(detail.items) &&
    (detail.conversation === undefined || Array.isArray(detail.conversation)) &&
    validQueue(detail.promptQueue, detail.session.id) &&
    validQueue(queue, detail.session.id)
  )
}

function validQueue(rows, session) {
  if (!Array.isArray(rows)) return false
  const ids = new Set()
  for (const row of rows) {
    if (!validId(row?.id) || row.sessionId !== session || typeof row.text !== "string") return false
    ids.add(row.id.toLowerCase())
  }
  return ids.size === rows.length
}

function sessionEcho(entry, detail, queue) {
  return promptEcho({ ...entry, route: { id: entry.route.session } }, detail, queue)
}

function sharedReads(get) {
  const pages = new Map()
  return (path) => {
    if (!pages.has(path)) pages.set(path, get(path))
    return pages.get(path)
  }
}
