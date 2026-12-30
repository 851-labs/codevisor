import { transcriptFingerprint } from "./answer-bodies.mjs"
import { publicSource } from "./conversation-visibility.mjs"
import { conversation, publicSnapshot } from "./conversation.mjs"
import { maxPromptBytes } from "./prompt-input.mjs"
import { hasHiddenTag, isMessageUuid, selectedQuote } from "./quote-tags.mjs"
import { validId } from "./records.mjs"

const fields = ["history", "position", "message", "user", "excerpt"]
const maxQuotes = 8
const maxExcerptBytes = 4096

export function quoteOffers(source, reply) {
  const offers = new Map()
  if (!reply.ok || reply.route !== source.session.id || reply.truncated) return offers
  if (!publicChat(source.session)) return offers
  for (const line of reply.lines) offers.set(line.position, quoteStamp(line))
  return offers
}

export function quoteSelections(route, detail, state, quotes) {
  if (!state || !workspace(route) || !publicChat(detail.session)) throw unavailable()
  if (!Array.isArray(quotes) || !quotes.length || quotes.length > maxQuotes) throw unavailable()

  const selections = []
  let remaining = maxExcerptBytes
  for (let index = 0; index < quotes.length; index++) {
    const quote = quotes[index]
    if (!selectionFields(quote)) throw unavailable()
    const { history, position, message, user, excerpt } = quote
    if (!Number.isSafeInteger(position) || position < 0) throw unavailable()
    if (!isMessageUuid(message) || typeof user !== "boolean") throw unavailable()
    if (!validExcerpt(excerpt, remaining)) throw unavailable()
    const known = state.items.get(position)
    if (history !== state.key || !known?.public || !known.quote) throw unavailable()
    if (known.id.toLowerCase() !== message || known.role !== (user ? "user" : "assistant"))
      throw unavailable()

    const locator = { historyKey: history, sequence: position, id: known.id }
    selections.push({ locator, known, excerpt: excerpt.trim() })
    remaining -= Buffer.byteLength(excerpt)
  }
  return selections
}

export function verifySource(page, known) {
  const item = page.items[0]
  if (item.isGenerating !== false || !publicChat(page.session) || !publicSnapshot(page, 0))
    throw unavailable()
  if (transcriptFingerprint(item) !== known.content) throw unavailable()
}

export function quoteLine(route, page, known, bodies) {
  verifySource(page, known)
  const view = conversation(route, page, { positions: true, bodies })
  const [line] = view.lines
  if (view.truncated || !line || quoteStamp(line) !== known.quote) throw unavailable()
  return line
}

export function serializeQuotes(state, selections, lines) {
  const tags = selections.map(({ locator, known, excerpt }) => {
    if (state.items.get(locator.sequence) !== known) throw unavailable()
    return selectedQuote(lines.get(known), excerpt)
  })
  const text = tags.join("\n")
  if (Buffer.byteLength(text) > maxPromptBytes) throw unavailable()
  return text
}

function workspace(route) {
  return (
    [route.id, route.serverId, route.projectId, route.workspaceId].every(validId) &&
    typeof route.createdAt === "string" &&
    route.createdAt.length > 0
  )
}

function publicChat({ origin, ...session }) {
  if (origin != null && !["codevisor", "imported", "herdman"].includes(origin)) return false
  return publicSource(session)
}

function quoteStamp(line) {
  if (!isMessageUuid(line.message) || line.streaming || line.notice || line.truncated)
    return undefined
  return transcriptFingerprint([line.message, line.user, line.text, line.outgoing])
}

function selectionFields(quote) {
  if (!quote || typeof quote !== "object" || Array.isArray(quote)) return false
  return (
    Reflect.ownKeys(quote).length === fields.length &&
    fields.every((key) => Object.hasOwn(quote, key))
  )
}

function validExcerpt(excerpt, remaining) {
  return (
    typeof excerpt === "string" &&
    Buffer.byteLength(excerpt) <= remaining &&
    excerpt.isWellFormed() &&
    excerpt.trim() !== "" &&
    !/(?!\r\n|[\n\t])[\p{Cc}\p{Bidi_Control}\uFFFC]/u.test(excerpt) &&
    !hasHiddenTag(excerpt)
  )
}

function unavailable() {
  return new Error("Quote unavailable")
}
