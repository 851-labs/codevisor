import { closesFence, fenceStart } from "./markdown-fences.mjs"

const maxColumns = 32
export const maxCells = 2_048
const maxBytes = 65_536
const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" })
const codeIndent = /^(?: {4}| {0,3}\t)/u
const otherBlock = /^(?:`{3}|~{3}|>|(?:#{1,6}|[-*+]|\d{1,9}[.)])[ \t])/u
const asciiSpace = " \t\n\f\r"

export function parseTable(lines, header, budget = maxCells) {
  if (!Number.isInteger(header) || header < 0 || header + 1 >= lines.length) return undefined
  const first = lines[header]
  const separator = lines[header + 1]
  if (!first.includes("|")) return undefined

  let bytes = Buffer.byteLength(first) + 1 + Buffer.byteLength(separator)
  if (bytes > maxBytes) return undefined

  const columns = separatorColumns(separator)
  if (!columns || columns > budget) return undefined
  const cells = tableFields(dataLine(first))
  if (cells.length !== columns) return undefined

  let next = header + 2
  while (next < lines.length) {
    const raw = lines[next]
    const line = dataLine(raw)
    if (!line) break
    const size = Buffer.byteLength(raw)
    if (size > maxBytes) return undefined

    const row = tableFields(line)
    if (!row.length) break
    if (row.length > maxColumns) return undefined
    if (separatorColumns(lines[next + 1]) === row.length) break

    bytes += 1 + size
    if (bytes > maxBytes || cells.length + columns > budget) return undefined
    for (let i = 0; i < columns; i++) cells.push(row[i] ?? "")
    next++
  }
  return { cells, columns, next }
}

function tableLine(raw) {
  if (!raw.includes("|") || raw.includes("\r") || codeIndent.test(raw)) return ""
  return trimSpace(raw)
}

function dataLine(raw) {
  const line = tableLine(raw)
  return otherBlock.test(line) ? "" : line
}

function separatorColumns(raw = "") {
  if (raw.length > maxBytes || !raw.includes("-")) return 0
  const line = tableLine(raw)
  if (!line || /[^|: \t-]/u.test(line)) return 0

  const fields = tableFields(line)
  if (fields.length > maxColumns) return 0
  return fields.every((field) => /^:?-+:?$/u.test(field)) ? fields.length : 0
}

function tableFields(line) {
  const fields = []
  let start = 0
  for (const at of dividingPipes(line)) {
    if (at > 0) fields.push(tableCell(line.slice(start, at)))
    if (fields.length > maxColumns) return fields
    start = at + 1
  }
  if (start > 0 && start < line.length) fields.push(tableCell(line.slice(start)))
  return fields
}

function tableCell(raw) {
  const text = trimSpace(raw)
  if (!text.includes("\\|")) return text
  return text.replace(/\\[\\|]/gu, (pair) => (pair === "\\|" ? "|" : pair))
}

function trimSpace(text) {
  let start = 0
  let end = text.length
  while (start < end && asciiSpace.includes(text[start])) start++
  while (end > start && asciiSpace.includes(text[end - 1])) end--
  return text.slice(start, end)
}

function* dividingPipes(line) {
  const next = graphemeReader(line)
  const codeEnds = inlineCodeEnds(line, next)
  let at = 0
  while (at < line.length) {
    const start = at
    at = next(start)
    if (at !== start + 1) continue
    if (line[start] === "\\") at = escapedEnd(line, at, next)
    else if (codeEnds[start]) at = codeEnds[start]
    else if (line[start] === "|") yield start
  }
}

function graphemeReader(line) {
  if (!/[\u0080-\u{10ffff}]/u.test(line)) return (at) => at + 1
  const ends = new Uint32Array(line.length)
  for (const { index, segment } of graphemes.segment(line)) ends[index] = index + segment.length
  return (at) => ends[at]
}

function inlineCodeEnds(line, next) {
  if (!line.includes("`")) return []
  const ends = new Uint32Array(line.length)
  const previous = new Map()
  let at = 0
  while (at < line.length) {
    const start = at
    at = next(start)
    if (line[start] !== "`") continue

    const end = runEnd(line, start)
    at = next(end - 1)
    if (at !== end) continue
    const width = end - start
    const open = previous.get(width)
    if (open !== undefined) ends[open] = end
    previous.set(width, start)
  }
  return ends
}

function escapedEnd(line, at, next) {
  if (at === line.length) return at
  if (!"*_~`".includes(line[at])) return next(at)
  return next(runEnd(line, at) - 1)
}

function runEnd(line, start) {
  let end = start + 1
  while (line[end] === line[start]) end++
  return end
}

export function projectTables(text, renderCell, renderText = (value) => value) {
  if (!text.includes("|") || !text.includes("\n")) return renderText(text)
  const lines = text.replaceAll("\r\n", "\n").split("\n")
  const parts = []
  let start = 0
  let remaining = maxCells
  for (let i = 0; i < lines.length && remaining > 0; i++) {
    const fence = fenceStart(lines[i])
    if (fence) {
      while (++i < lines.length && !closesFence(lines[i].trim(), fence)) continue
      continue
    }
    const table = parseTable(lines, i, remaining)
    if (!table) continue
    if (start < i) parts.push(renderText(lines.slice(start, i).join("\n")))
    const cells = table.cells.map((cell) => renderCell(cell))
    if (cells.includes(undefined)) return undefined
    const rows = []
    for (let j = 0; j < cells.length; j += table.columns) {
      const fields = cells.slice(j, j + table.columns).map((cell) => cell.replaceAll("|", "\\|"))
      rows.push("| " + fields.join(" | ") + " |")
      if (j === 0) rows.push(lines[i + 1])
    }
    const projected = parseTable(rows, 0)
    if (
      !projected ||
      projected.next !== rows.length ||
      projected.cells.some((value, j) => value !== cells[j])
    )
      return undefined
    parts.push(rows.join("\n"))
    remaining -= cells.length
    start = table.next
    i = start - 1
  }
  if (!start) return renderText(text)
  if (start < lines.length) parts.push(renderText(lines.slice(start).join("\n")))
  return parts.includes(undefined) ? undefined : parts.join("\n")
}
