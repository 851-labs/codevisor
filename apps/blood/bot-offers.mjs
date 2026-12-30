import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { inspectBotOffers, issueBotPrompt } from "./bot-delivery.mjs"
import { validId } from "./records.mjs"

const slotLimit = 8
const receiptLimit = 32

export class BotOffers {
  #homes = new Map()
  #refreshes = new Map()

  entry(session, ticket) {
    return this.#homes.get(session)?.entries.get(ticket)
  }

  tracks(entry) {
    return this.entry("bot:" + entry.route.id, entry.ticket) === entry
  }

  dismiss(session, ticket, scope) {
    const home = this.#homes.get(session)
    if (!home || home.token !== scope) return false
    if (home.retired.delete(ticket)) return true
    const entry = home.entries.get(ticket)
    if (!entry || entry.working || entry.bot.token !== scope) return false
    return home.entries.delete(ticket)
  }

  async offer(editor, listing, page, get, verify) {
    if (!validId(editor?.route?.id)) return {}
    const session = "bot:" + editor.route.id
    const previous = this.#homes.get(session)
    const seed = issueBotPrompt(editor, listing, page, get, verify)
    this.#refreshes.set(session, seed)
    try {
      if (!seed) return {}
      const owned = previous?.token === seed.bot.token && sameOwner(previous, seed)
      const same = owned && isDeepStrictEqual(previous.target, seed.target)
      const entries = [...(previous?.entries.values() ?? [])].filter(
        (entry) => owned && !entry.working
      )
      const results = await inspectBotOffers(seed, page, entries, previous)
      if (!results || this.#refreshes.get(session) !== seed) return {}

      const conflict = owned && reconcile(previous, entries, results) === "conflict"
      const home = same ? previous : replaceHome(previous, seed, owned)
      this.#homes.set(session, home)
      const changed =
        !same &&
        previous?.token === home.token &&
        [...previous.entries.values()].some((entry) => entry.body || entry.working)
      if (conflict || changed) return receipts(home)
      return publish(home, seed)
    } catch {
      return {}
    } finally {
      if (this.#refreshes.get(session) === seed) this.#refreshes.delete(session)
    }
  }
}

function sameOwner(home, seed) {
  return (
    isDeepStrictEqual(home.route, seed.route) &&
    isDeepStrictEqual(home.checkout, seed.checkout) &&
    isDeepStrictEqual({ ...home.target, settings: seed.target.settings }, seed.target)
  )
}

function replaceHome(previous, { bot, route, checkout, target }, owned) {
  const next = {
    token: bot.token,
    route,
    checkout,
    target,
    entries: new Map(),
    confirmed: [],
    retired: new Set()
  }
  if (!previous || previous.token !== bot.token) return next
  next.retired = previous.retired
  if (owned) next.confirmed = previous.confirmed
  for (const [ticket, entry] of previous.entries) {
    if (owned && (entry.body || entry.working)) next.entries.set(ticket, entry)
    else if (!entry.working) retire(next, ticket)
  }
  return next
}

function retire(home, ticket) {
  home.retired.add(ticket)
  if (home.retired.size > receiptLimit) home.retired.delete(home.retired.values().next().value)
}

function reconcile(home, entries, results) {
  let conflict = false
  for (const [index, entry] of entries.entries()) {
    if (entry.working || home.entries.get(entry.ticket) !== entry) continue
    if (results[index] === "conflict") conflict = true
    if (results[index] === "accepted") entry.accepted = "accepted"
    if (results[index] !== "confirmed") continue
    home.entries.delete(entry.ticket)
    home.confirmed.push(entry.ticket)
    if (home.confirmed.length > receiptLimit) home.confirmed.shift()
  }
  if (!conflict) return "current"
  for (const entry of home.entries.values()) {
    if (!entry.working && !entry.body) {
      home.entries.delete(entry.ticket)
      retire(home, entry.ticket)
    }
  }
  return "conflict"
}

function receipts(home) {
  const reply = { receipts: home.confirmed.map((ticket) => ({ ticket, result: "confirmed" })) }
  if (home.retired.size) reply.bot_retired = [...home.retired]
  return reply
}

function publish(home, seed) {
  if (home.entries.size < slotLimit) home.entries.set(seed.ticket, seed)
  while (home.entries.size < slotLimit) {
    const ticket = randomUUID()
    home.entries.set(ticket, { ...seed, ticket })
  }

  const slots = []
  for (const entry of home.entries.values()) {
    if (entry.working) continue
    entry.bot = seed.bot
    if (entry.body) continue
    entry.anchor = seed.anchor
    slots.push(entry.ticket)
  }

  const reply = { bot_slots: slots, ...receipts(home) }
  if (slots.length === slotLimit) {
    reply.ticket = slots[0]
    reply.confirmed = home.confirmed.at(-1)
  }
  return reply
}
