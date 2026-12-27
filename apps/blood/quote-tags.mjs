const opening = "<codevisor-quote"
const closing = "</codevisor-quote>"
const hiddenTag = /(?:<|&(?:amp;)*lt;)\s*(?:\/\s*)?codevisor-/i
const messageUuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i
const separator = "\0"
const quoteLimit = 16
const titleLimit = 80
const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" })

export function hasHiddenTag(text) {
  return hiddenTag.test(text)
}

export function isMessageUuid(value) {
  return typeof value === "string" && messageUuid.test(value)
}

export function quotedPrompt(source, display) {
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
  return project(display(parts.join("")), quotes)
}

function readQuote(content, display) {
  const header = readHeader(content)
  if (!header) return undefined

  const body = content.slice(header.end)
  const words = display(body)
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&")
    .replace(/\p{White_Space}+/gu, " ")
    .trim()
  if (!words || hasHiddenTag(words) || /\p{Cc}/u.test(words)) return undefined

  const legacy = body.startsWith("\n") && body.endsWith("\n")
  return { role: header.role, message: header.message, label: title(words), legacy }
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

function project(text, quotes) {
  const prompt = { parts: [], bytes: 0, quotes: [] }
  const parts = text.split(separator)
  for (const [index, part] of parts.entries()) {
    if (index % 2 === 0) append(prompt, part)
    else appendQuote(prompt, quotes[Number(part)])
  }
  return { text: prompt.parts.join(""), quotes: prompt.quotes }
}

function append(prompt, text) {
  prompt.parts.push(text)
  prompt.bytes += Buffer.byteLength(text)
}

function appendQuote(prompt, { label, role, message }) {
  const start = prompt.bytes
  append(prompt, "“" + label + "”")
  const mark = { start, end: prompt.bytes, label }
  prompt.quotes.push({ mark, role, message })
}
