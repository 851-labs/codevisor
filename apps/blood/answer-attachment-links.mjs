import { fenceStart, readFence } from "./markdown-fences.mjs"
import { namedLinkAt } from "./markdown-links.mjs"
import { maxCells, parseTable } from "./markdown-table.mjs"

const origin = "https://attachments.codevisor.invalid/"
const linkBytes = 1536
const destinationBytes = 1024

export function answerAttachmentText(text, files) {
  if (!files?.length || !text.includes(origin) || !text.includes("](")) return text
  const byId = new Map(files.map((file) => [file.fileId, file.kind]))
  const source = text.split("\n")
  const lines = source.map((line) => line.replace(/\r$/u, ""))
  const result = lines.slice()
  let remaining = maxCells
  let start = 0

  for (let i = 0; i < lines.length;) {
    const line = lines[i]
    const code = !line.trim() || indentedCode(line)
    const fence = !code && blockFence(lines, i)
    const table = !code && !fence && remaining && parseTable(lines, i, remaining)
    if (!code && !fence && !table) {
      i++
      continue
    }

    renderParagraph(lines, result, start, i, byId)
    if (table) {
      remaining -= table.cells.length
      renderTable(lines, result, i, table, byId)
    }
    i = table?.next ?? fence?.next ?? i + 1
    start = i
  }
  renderParagraph(lines, result, start, lines.length, byId)
  return result.map((line, i) => line + source[i].slice(lines[i].length)).join("\n")
}

function indentedCode(line) {
  const quote = / {0,3}>[ \t]?/uy
  let offset = 0
  while (quote.test(line)) offset = quote.lastIndex
  return /^(?: {4}| {0,3}\t)/u.test(line.slice(offset))
}

function blockFence(lines, index) {
  const line = lines[index]
  const first = line.indexOf("`")
  if (first >= 0) {
    const mark = fenceStart(line)?.mark
    if (mark?.startsWith("`") && line.includes("`", first + mark.length)) return undefined
  }
  return readFence(lines, index)
}

function renderParagraph(lines, result, start, end, byId) {
  if (start === end) return
  const paragraph = lines.slice(start, end).join("\n")
  const visible = renderInline(paragraph, byId)
  if (visible === paragraph) return

  let index = start
  for (const line of visible.split("\n")) result[index++] = line
}

function renderTable(lines, result, start, { cells, columns, next }, byId) {
  const visible = cells.map((cell) => renderInline(cell, byId))
  if (visible.every((cell, i) => cell === cells[i])) return

  const rows = lines.slice(start, next)
  const framed = rows.slice()
  for (let i = 0; i < cells.length; i += columns) {
    const fields = visible.slice(i, i + columns)
    if (fields.every((field, offset) => field === cells[i + offset])) continue
    const row = i === 0 ? 0 : i / columns + 1
    rows[row] = renderRow(rows[row], byId)
    framed[row] = "| " + fields.map((field) => field.replaceAll("|", "\\|")).join(" | ") + " |"
  }

  const parsed = parseTable(rows, 0)
  const preserved =
    parsed?.next === rows.length &&
    parsed.columns === columns &&
    visible.every((cell, i) => cell === parsed.cells[i])
  const output = preserved ? rows : framed
  for (let i = 0; i < output.length; i++) result[start + i] = output[i]
}

function renderRow(row, byId) {
  let visible = renderInline(row, byId)
  if (!row.trimStart().startsWith("|") && visible.trimStart().startsWith("|"))
    visible = "| " + visible
  if (!row.trimEnd().endsWith("|") && visible.trimEnd().endsWith("|")) visible += " |"
  return visible
}

function renderInline(text, byId) {
  if (!text.includes(origin) || !text.includes("](")) return text
  const parts = []
  let cursor = 0
  for (const link of inlineLinks(text)) {
    const kind = attachmentKind(link.destination, byId)
    if (!kind) continue
    appendText(parts, text.slice(cursor, link.start))
    if (!link.image || kind !== "image") appendText(parts, visibleLabel(link.body))
    cursor = link.end
  }
  if (!cursor) return text
  appendText(parts, text.slice(cursor))
  return parts.join("")
}

function* inlineLinks(text) {
  const code = inlineCodeEnds(text)
  const tokens = /\\!?\[|\\.|`+|!?\[|\]|\n/gu
  let open
  for (let token = tokens.exec(text); token; token = tokens.exec(text)) {
    const [mark] = token
    if (mark.startsWith("\\")) continue
    if (mark.startsWith("`")) {
      tokens.lastIndex = code.get(token.index) ?? tokens.lastIndex
      continue
    }
    if (mark.endsWith("[")) {
      open = token
      continue
    }

    const start = open
    open = undefined
    if (!start || mark !== "]" || text[tokens.lastIndex] !== "(") continue
    const link = readLink(text, start.index, token.index)
    if (!link) continue
    tokens.lastIndex = link.end

    yield { ...link, start: start.index, image: start[0] === "![" }
  }
}

function appendText(parts, value) {
  if (!value) return
  if (value.startsWith("(") && parts.at(-1)?.endsWith("]")) parts.push(" ")
  parts.push(value)
}

function inlineCodeEnds(text) {
  const ends = new Map()
  const previous = new Map()
  for (const { 0: run, index } of text.matchAll(/\\.|`+/gu)) {
    if (run.startsWith("\\")) continue
    const open = previous.get(run.length)
    if (open !== undefined) ends.set(open, index + run.length)
    previous.set(run.length, index)
  }
  return ends
}

function readLink(text, start, close) {
  const bracket = text[start] === "!" ? start + 1 : start
  if (close - bracket >= linkBytes) return undefined
  const body = text.slice(bracket + 1, close)
  if (body.includes("\n")) return undefined
  const named = namedLinkAt(text, bracket)
  if (named?.body === body) return named

  const candidate = text.slice(bracket, bracket + linkBytes)
  const target =
    /\]\([ \t]*(?:<([^<>\\\r\n]+)>|((?:[^\s()<>\\]|\([^\s()<>\\]*\))+))(?:[ \t]+(?:"[^"\r\n]*"|'[^'\r\n]*'))?[ \t]*\)/uy
  target.lastIndex = close - bracket
  const match = target.exec(candidate)
  if (!match || Buffer.byteLength(candidate.slice(0, target.lastIndex)) > linkBytes)
    return undefined
  const destination = match[1] ?? match[2]
  if (Buffer.byteLength(destination) > destinationBytes) return undefined
  return { body, destination, end: bracket + target.lastIndex }
}

function attachmentKind(destination, byId) {
  if (!destination.startsWith(origin) || /[#\s|]/u.test(destination)) return undefined
  const [id] = destination.slice(origin.length).split("?", 1)
  return byId.get(id)
}

function visibleLabel(body) {
  if (!body.trim() || body.includes(origin)) return "Link"
  return body
}
