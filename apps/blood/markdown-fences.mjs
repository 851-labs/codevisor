export function fenceStart(source) {
  const line = source.trimStart()
  const open = /^(?:(?:[-*+]|\d{1,9}[.)]) +)?(`{3,}|~{3,})/u.exec(line)
  if (!open) return undefined
  const mark = open[1]
  const indent =
    open[0].length === mark.length ? 0 : source.length - line.length + open[0].length - mark.length
  return { mark, indent }
}

export function closesFence(line, { mark }) {
  return line.startsWith(mark) && /^(`+|~+)$/u.test(line)
}

export function readFence(lines, start) {
  if (!Number.isInteger(start) || start < 0 || start >= lines.length) return undefined
  const line = lines[start]
  const open = fenceStart(line) ?? quotedOpening(line)
  if (!open) return undefined

  const rows = []
  let next = start + 1
  while (next < lines.length) {
    const row = fenceRow(lines[next], open)
    if (row === undefined) break
    next++
    if (closingRow(row, open)) return { rows, next, closed: true }
    rows.push(withoutMargin(row, open.indent))
  }
  return { rows, next, closed: false }
}

function quotedOpening(line) {
  let depth = 0
  let end = 0
  let margin = 0
  let listDepth
  const marker = / {0,3}>[ \t]?/uy
  const list = / {0,3}(?:[-*+]|\d{1,9}[.)]) {1,4}(?! )/uy
  while (end < line.length) {
    marker.lastIndex = end
    list.lastIndex = end
    if (marker.test(line)) {
      depth++
      end = marker.lastIndex
    } else if (!margin && list.test(line)) {
      margin = list.lastIndex - end
      listDepth = depth
      end = list.lastIndex
    } else break
  }
  if (!depth) return undefined
  const opening = /^( {0,3})(`{3,}|~{3,})/u.exec(line.slice(end))
  if (!opening) return undefined
  const [prefix, spaces, mark] = opening
  if (mark[0] === "`" && line.includes("`", end + prefix.length)) return undefined
  return { mark, depth, indent: spaces.length, margin, listDepth }
}

function fenceRow(line, { depth, margin, listDepth }) {
  if (!depth) return line
  const marker = / {0,3}>[ \t]?/uy
  let end = 0
  for (let level = 0; level <= depth; level++) {
    if (level === listDepth) {
      const start = end
      while (end < start + margin && line[end] === " ") end++
      if (end < line.length && end < start + margin) return undefined
    }
    if (level === depth) break
    marker.lastIndex = end
    if (!marker.test(line)) return undefined
    end = marker.lastIndex
  }
  return line.slice(end)
}

function closingRow(row, open) {
  if (!open.depth) return closesFence(row.trim(), open)
  const close = /^ {0,3}(`+|~+)[ \t]*\r?$/u.exec(row)
  return close?.[1].startsWith(open.mark)
}

function withoutMargin(row, indent) {
  let start = 0
  while (start < indent && row[start] === " ") start++
  return row.slice(start)
}
