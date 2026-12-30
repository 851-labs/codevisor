import { createHash, randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { botRows } from "./bot-history.mjs"
import { hasHiddenTag, isMessageUuid, selectedBotQuote } from "./quote-tags.mjs"

export const botPromptBytes = 8192
const fields = new Set(["history", "message", "position", "user", "excerpt"])

function changed() {
  return new Error("Bot quote source changed")
}

function eligible(row) {
  const { source, line } = row
  return (
    !row.clipped &&
    !line.notice &&
    !!line.text.trim() &&
    isMessageUuid(line.message) &&
    line.message === source?.id &&
    Number.isSafeInteger(row.sequence + 1) &&
    source.sequence === row.sequence &&
    source.sender === (line.user ? "user" : "bot") &&
    !hasHiddenTag(source.text) &&
    !hasHiddenTag(line.text)
  )
}

function stamp(row) {
  return createHash("sha256")
    .update(JSON.stringify([row.source, row.line.text]))
    .digest("hex")
}

function validate(quote) {
  if (
    !quote ||
    typeof quote !== "object" ||
    Array.isArray(quote) ||
    !Object.keys(quote).every((key) => fields.has(key)) ||
    !isMessageUuid(quote.history) ||
    !isMessageUuid(quote.message) ||
    !Number.isSafeInteger(quote.position) ||
    quote.position < 1 ||
    typeof quote.user !== "boolean"
  )
    throw changed()
  const text = quote.excerpt
  if (
    typeof text !== "string" ||
    !text.length ||
    text.trim() !== text ||
    !text.isWellFormed() ||
    hasHiddenTag(text) ||
    /[\p{Bidi_Control}\p{Cc}]/u.test(text.replaceAll("\n", "").replaceAll("\t", ""))
  )
    throw changed()
}

export class BotQuotes {
  #current = new Map()

  offer(history) {
    const { rows, reply } = history
    const previous = this.#current
    const current = new Map()
    this.#current = current
    if (!reply.bot_scope || reply.archived || reply.thread_title) return
    const entries = new Map(rows.map((row) => [row.sequence, row]))
    let remaining = 2 ** 20 - 1 - Buffer.byteLength(JSON.stringify(reply))
    const lines = reply.lines.slice()
    reply.lines = lines
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]
      if (line.notice || line.marker) continue
      const row = entries.get(line.bot_sequence)
      if (
        !row ||
        row.line.message !== line.message ||
        row.line.text !== line.text ||
        row.line.user !== line.user ||
        !eligible(row)
      )
        continue
      const digest = stamp(row)
      const prior = previous.get(row.sequence)
      const token = prior?.digest === digest ? prior.token : randomUUID()
      const cost = Buffer.byteLength(',"bot_quote":"' + token + '"')
      if (remaining <= cost) break
      remaining -= cost
      current.set(row.sequence, { token, digest })
      lines[i] = { ...line, bot_quote: token }
    }
  }

  #source(quote) {
    const expected = this.#current.get(quote.position)
    if (expected?.token !== quote.history) throw changed()
    return expected
  }

  #text(owner, quote, page) {
    const expected = this.#source(quote)
    const rows = botRows(owner, page)
    const row = rows[0]
    if (
      rows.length !== 1 ||
      (page.hasMore && quote.position === 1) ||
      !eligible(row) ||
      row.sequence !== quote.position ||
      row.line.message !== quote.message ||
      row.line.user !== quote.user ||
      stamp(row) !== expected.digest
    )
      throw changed()
    return selectedBotQuote(row.line, quote.excerpt)
  }

  async prepare(entry) {
    const { text, quotes } = entry.input
    if (!quotes) return undefined
    if (
      !quotes.length ||
      quotes.length > 8 ||
      text.trimStart().startsWith("/") ||
      hasHiddenTag(text)
    )
      throw changed()
    const sources = new Set()
    let bytes = 0
    for (const quote of quotes) {
      validate(quote)
      this.#source(quote)
      bytes += Buffer.byteLength(quote.excerpt)
      if (bytes > 4096) throw changed()
      sources.add(quote.position)
    }
    const positions = [...sources]
    const wireText = (pages) => {
      if (!Array.isArray(pages) || pages.length !== positions.length) throw changed()
      const tags = quotes.map((quote) =>
        this.#text(entry.route, quote, pages[positions.indexOf(quote.position)])
      )
      if (text) tags.push("\n" + text)
      return tags.join("\n")
    }
    const pages = await readBotSources("sessions/" + entry.route.session, positions, entry.bot.get)
    const wire = wireText(pages)
    if (Buffer.byteLength(wire) > botPromptBytes || (entry.body && entry.body.text !== wire))
      throw changed()
    return {
      wire,
      positions,
      validate(fresh) {
        if (
          !Array.isArray(fresh.bots) ||
          !isDeepStrictEqual(positions, fresh.positions) ||
          wireText(fresh.sources) !== wire
        )
          throw changed()
      }
    }
  }
}

export function readBotSources(session, positions, get) {
  if (
    !Array.isArray(positions) ||
    !positions.length ||
    positions.length > 8 ||
    !positions.every((n) => Number.isSafeInteger(n) && n > 0 && Number.isSafeInteger(n + 1))
  )
    throw changed()
  return Promise.all(positions.map((n) => get(session + "/conversation?limit=1&before=" + (n + 1))))
}
