import { readFence } from "./markdown-fences.mjs"
import { literalCalls, namedLinkAt } from "./markdown-links.mjs"
import { parseTable, maxCells } from "./markdown-table.mjs"

const opening = "<codevisor-quote"
const closing = "</codevisor-quote>"
const hiddenTag = /(?:<|&(?:amp;)*lt;)\s*(?:\/\s*)?codevisor-/i
const messageUuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i
const separator = "\0"
const quoteLimit = 16
const titleLimit = 80
const excerptBudget = 4096
const inlineLimit = 127
const inlineBytes = 16 * 1024
const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" })

export function hasHiddenTag(text) {
  return hiddenTag.test(text)
}

export function isMessageUuid(value) {
  return typeof value === "string" && messageUuid.test(value)
}

export function selectedQuote(line, excerpt) {
  if (!matchesExcerpt(visibleSource(line), excerpt)) throw new Error("Quote text changed")
  const role = line.user ? "user" : "assistant"
  const id = line.user && isMessageUuid(line.outgoing) ? line.outgoing : line.message
  return `${opening} role="${role}" message="${id.toUpperCase()}">${excerpt}${closing}`
}

export function selectedBotQuote(line, excerpt) {
  if (!isMessageUuid(line.message) || !matchesExcerpt(visibleSource(line), excerpt))
    throw new Error("Bot quote text changed")
  const role = line.user ? "user" : "assistant"
  return `${opening} role="${role}" message="${line.message}">${excerpt}${closing}`
}

export function quotedPrompt(source, display, options = {}) {
  if (!hasHiddenTag(source)) return { text: display(source), quotes: [] }
  if (source.includes(separator)) return undefined

  const markers = source.matchAll(new RegExp(hiddenTag, "gi"))
  const parts = []
  const quotes = []
  let cursor = 0
  for (const marker of markers) {
    if (quotes.length === quoteLimit) return undefined
    if (!source.startsWith(opening, marker.index)) return undefined
    const close = markers.next().value
    if (!close || !source.startsWith(closing, close.index)) return undefined

    const content = source.slice(marker.index + opening.length, close.index)
    const quote = readQuote(content, display)
    if (!quote) return undefined

    parts.push(source.slice(cursor, marker.index), separator + quotes.length + separator)
    quotes.push(quote)
    cursor = close.index + closing.length
    if (quote.legacy) cursor = joinBlock(parts, source, cursor)
  }
  parts.push(source.slice(cursor))
  return project(display(parts.join("")), quotes, options.history === true)
}

export function createQuoteBinder() {
  let remaining = excerptBudget
  const documents = new WeakMap()
  return ({ mark, exact }, source) => {
    mark.source = source.message
    if (!documents.has(source)) documents.set(source, visibleSource(source))
    const text = documents.get(source)
    if (!text) {
      mark.truncated = true
      return
    }

    const excerpt = verifiedExcerpt(text, exact, mark.label, remaining)
    if (excerpt === undefined) {
      mark.truncated = true
      return
    }
    if (excerpt === mark.label) return

    mark.excerpt = excerpt
    remaining -= Buffer.byteLength(excerpt)
  }
}

function verifiedExcerpt(text, exact, label, remaining) {
  const budget = exact === label ? excerptBudget : remaining
  if (Buffer.byteLength(exact) > budget) return undefined
  if (/[\p{Bidi_Control}\p{Cc}]/u.test(exact.replace(/[\t\n\r]/gu, ""))) return undefined
  if (matchesExcerpt(text, exact)) return exact

  const words = foldSpaces(exact).trim()
  return matchesExcerpt(foldSpaces(text), words, true) ? words : undefined
}

function matchesExcerpt(text, query, unique = false) {
  if (!query) return false
  const clusters = graphemes.segment(text)
  let found = false
  for (let at = text.indexOf(query); at >= 0; at = text.indexOf(query, at + 1)) {
    if (!atBoundary(clusters, at) || !atBoundary(clusters, at + query.length)) continue
    if (!unique) return true
    if (found) return false
    found = true
  }
  return found
}

function foldSpaces(text) {
  return text.replace(/[ \t\n\r\u00a0]+/gu, " ")
}

function visibleSource({ user, text, quotes }) {
  if (!user) return renderedAnswer(text)
  if (!quotes?.length) return text

  const bytes = Buffer.from(text)
  const parts = []
  let cursor = 0
  for (const { start, end } of quotes) {
    parts.push(bytes.toString("utf8", cursor, start))
    cursor = end
  }
  parts.push(bytes.toString("utf8", cursor))
  if (parts.every((part) => !part.trim())) return ""
  return parts.join(separator)
}

function renderedAnswer(text) {
  const lines = text.replaceAll("\r\n", "\n").split("\n")
  const blocks = []
  const paragraph = []
  let remaining = maxCells
  function finishParagraph() {
    if (!paragraph.length) return
    blocks.push(renderedInline(paragraph.join(" ")))
    paragraph.length = 0
  }

  for (let i = 0; i < lines.length; i++) {
    const fence = readFence(lines, i)
    if (fence) {
      finishParagraph()
      const code = fence.rows.map((row) => (literalCalls(row) ? row : withoutDestinations(row)))
      blocks.push(code.join("\n"))
      i = fence.next - 1
      continue
    }

    const table = parseTable(lines, i, remaining)
    if (table) {
      remaining -= table.cells.length
      finishParagraph()
      const rows = []
      for (let j = 0; j < table.cells.length; j += table.columns) {
        rows.push(
          table.cells
            .slice(j, j + table.columns)
            .map(renderedInline)
            .join("\t")
        )
      }
      blocks.push(rows.join("\n"))
      i = table.next - 1
      continue
    }

    const line = lines[i].trim()
    const prose = proseBlock(line)
    if (prose === line && line) {
      paragraph.push(line)
      if (lines[i].endsWith("  ")) finishParagraph()
      continue
    }

    finishParagraph()
    if (prose) blocks.push(renderedInline(prose))
  }
  finishParagraph()
  return blocks.filter(Boolean).join("\n\n")
}

function proseBlock(line) {
  if (/^(?:-{3,}|\*{3,}|_{3,})$/u.test(line)) return ""
  if (line.startsWith("> ")) return line.slice(2)
  return line.replace(/^(?:#{1,6}|[-*+]|\d{1,9}[.)]) /u, "").trimStart()
}

function withoutDestinations(text, literal) {
  let start = text.indexOf("](")
  if (start < 0) return text

  const visible = []
  let cursor = 0
  while (start >= 0) {
    if (literal?.has(start)) {
      start = text.indexOf("](", start + 2)
      continue
    }
    visible.push(text.slice(cursor, start), separator)
    cursor = destinationEnd(text, start + 2)
    start = text.indexOf("](", cursor)
  }
  visible.push(text.slice(cursor))
  return visible.join("")
}

function destinationEnd(text, start) {
  let depth = 1
  for (let i = start; i < text.length; i++) {
    if (text[i] === "\\") i++
    else if (text[i] === "(") depth++
    else if (text[i] === ")") depth--
    if (depth === 0) return i + 1
  }
  return text.length
}

function renderedInline(text) {
  if (!/[[_*`~]/u.test(text) || Buffer.byteLength(text) > inlineBytes)
    return withoutDestinations(text)
  const scan = { parts: [], cursor: 0, remaining: inlineLimit }
  const code = new Set()
  const tokens = /\\(?:\*+|_+|~+|`+|.)|\[|`+|\*+|_+|~+|\r/gsu
  const clusters = graphemes.segment(text)
  while (scan.remaining > 0) {
    const match = tokens.exec(text)
    if (!match) break
    const [token] = match
    if (token === "\r") scan.open = undefined
    if (token === "\r" || token.startsWith("\\")) continue
    if (!atBoundary(clusters, match.index) || !atBoundary(clusters, tokens.lastIndex)) continue

    if (token === "[" || token.startsWith("`")) {
      const span = inlineContent(text, match, clusters)
      if (!span && token === "[") continue
      if (!span && unambiguousLinkAhead(text, tokens.lastIndex)) continue
      if (!span || scan.remaining < 2) break
      scan.parts.push(text.slice(scan.cursor, match.index), span.body)
      if (token !== "[" && span.body.includes("](") && literalCalls(span.body))
        code.add(scan.parts.length - 1)
      scan.cursor = span.end
      tokens.lastIndex = span.end
      scan.remaining -= 2
      continue
    }
    emphasis(scan, text, token, match.index)
  }
  scan.parts.push(text.slice(scan.cursor))
  const visible = scan.parts.join("")
  if (!code.size) return withoutDestinations(visible)
  const literal = new Set()
  let offset = 0
  for (const [i, part] of scan.parts.entries()) {
    if (code.has(i)) {
      for (const match of part.matchAll(/\]\(/gu)) literal.add(offset + match.index)
    }
    offset += part.length
  }
  return withoutDestinations(visible, literal)
}

function unambiguousLinkAhead(text, start) {
  return !text.includes("`", start) && text.includes("](", start)
}

function atBoundary(clusters, index) {
  const cluster = clusters.containing(index)
  return !cluster || cluster.index === index
}

function inlineContent(text, match, clusters) {
  const [token] = match
  if (token === "[") return namedLink(text, match.index, clusters)

  const start = match.index + token.length
  const ticks = /`+/gu
  ticks.lastIndex = start
  for (const close of text.matchAll(ticks)) {
    const end = close.index + close[0].length
    if (close[0] !== token || !atBoundary(clusters, end)) continue
    return { body: text.slice(start, close.index), end }
  }
  return undefined
}

function namedLink(text, index, clusters) {
  const match = namedLinkAt(text, index)
  if (!match) return undefined
  const { body, end } = match
  if (!atBoundary(clusters, index + 1 + body.length) || !atBoundary(clusters, end)) return undefined
  return { body: renderedInline(body), end }
}

function emphasis(scan, text, token, start) {
  if (token.length > 2) {
    scan.open = undefined
    return
  }
  if (token === "~") return

  const end = start + token.length
  const left = neighbor(text[start - 1])
  const right = neighbor(text[end])
  const intraword = token === "**"
  const closes = left !== "space" && (intraword || right !== "word")
  const suffix = text[end] === "." && neighbor(text[end + 1]) === "word"
  if (closes && scan.open) {
    const open = scan.open
    scan.open = undefined
    const file = token.startsWith("_") && suffix
    if (open.token === token && !file) {
      scan.parts[open.index] = ""
      scan.parts.push(text.slice(scan.cursor, start))
      scan.cursor = end
      scan.remaining--
      return
    }
  }

  if (right === "space" || (!intraword && left === "word")) return
  if (token.startsWith("*") && (text[end] === "/" || suffix)) return
  scan.parts.push(text.slice(scan.cursor, start))
  scan.open = { token, index: scan.parts.length }
  scan.parts.push(token)
  scan.cursor = end
  scan.remaining--
}

function neighbor(char) {
  if (!char || /\p{White_Space}/u.test(char)) return "space"
  if (/[\p{ASCII}\u2000-\u206f]/u.test(char) && !/[a-z0-9]/iu.test(char)) return "punctuation"
  return "word"
}

function normalizedWords(text) {
  return text.replace(/\p{White_Space}+/gu, " ").trim()
}

function readQuote(content, display) {
  const header = readHeader(content)
  if (!header) return undefined

  const body = content.slice(header.end)
  const decoded = display(body)
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&")
  const words = normalizedWords(decoded)
  if (!words || hasHiddenTag(words) || /\p{Cc}/u.test(words)) return undefined

  const legacy = body.startsWith("\n") && body.endsWith("\n")
  const exact = legacy ? decoded.slice(1, -1) : decoded
  return { role: header.role, message: header.message, words, exact, legacy }
}

function readHeader(content) {
  const attribute = / (role|message|sent)="([^"]*)"/uy
  const fields = {}
  while (content[attribute.lastIndex] !== ">") {
    const match = attribute.exec(content)
    if (!match) return undefined
    const [, key, value] = match
    if (Object.hasOwn(fields, key) || !value.trim() || /\p{Cc}/u.test(value)) return undefined
    fields[key] = value
  }

  if (fields.role !== "user" && fields.role !== "assistant") return undefined
  if (!fields.message) return undefined
  const message = fields.message.replaceAll("&quot;", '"').replaceAll("&amp;", "&")
  const malformedUuid = /^[\da-f-]{36}$/i.test(message) && !isMessageUuid(message)
  if (malformedUuid) return undefined
  return { role: fields.role, message, end: attribute.lastIndex + 1 }
}

function title(words) {
  let count = 0
  for (const { index } of graphemes.segment(words)) {
    if (count === titleLimit) return words.slice(0, index).trimEnd() + "…"
    count++
  }
  return words
}

function joinBlock(parts, source, cursor) {
  while (source[cursor] === "\n") cursor++
  if (cursor < source.length) parts.push(source.startsWith(opening, cursor) ? " " : "\n")
  return cursor
}

function project(text, quotes, history) {
  const prompt = { parts: [], bytes: 0, quotes: [] }
  const parts = text.split(separator)
  for (const [index, part] of parts.entries()) {
    if (index % 2 === 0) append(prompt, part)
    else appendQuote(prompt, quotes[Number(part)], history)
  }
  return { text: prompt.parts.join(""), quotes: prompt.quotes }
}

function append(prompt, text) {
  prompt.parts.push(text)
  prompt.bytes += Buffer.byteLength(text)
}

function appendQuote(prompt, { words, exact, role, message }, history) {
  const label = title(words)
  const start = prompt.bytes
  append(prompt, "“" + label + "”")
  const mark = { start, end: prompt.bytes, label }
  if (history && isMessageUuid(message)) {
    mark.target = message.toLowerCase()
    mark.role = role
  }
  prompt.quotes.push({ mark, role, message, exact })
}
