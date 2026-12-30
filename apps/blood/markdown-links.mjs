import { readFence } from "./markdown-fences.mjs"
import { parseTable, projectTables, maxCells } from "./markdown-table.mjs"

export { fenceStart, closesFence } from "./markdown-fences.mjs"

const reference = /\]\s*:/u
const linkBytes = 1536
const destinationBytes = 1024
const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" })

export function namedLinkAt(text, index) {
  if (text[index] !== "[" || text[index - 1] === "!") return undefined
  const candidate = text.slice(index, index + linkBytes)
  const close = labelEnd(candidate)
  if (close <= 1) return undefined

  const target = /\]\(([^\p{Cc} ()<>\\]+)\)/uy
  target.lastIndex = close
  const match = target.exec(candidate)
  if (!match || Buffer.byteLength(match[1]) > destinationBytes) return undefined
  if (Buffer.byteLength(candidate.slice(0, target.lastIndex)) > linkBytes) return undefined
  return { body: candidate.slice(1, close), destination: match[1], end: index + target.lastIndex }
}

function labelEnd(label) {
  const flat = /^\[[^[\]\\\r\n]*\]\(/u.exec(label)
  const fallback = flat ? flat[0].length - 2 : -1
  if (flat ? !flat[0].includes("`") : !label.includes("`")) return fallback

  const tokens = /`+|[[\]\\\r\n]/gu
  tokens.lastIndex = 1
  let width = 0
  let clusters
  for (const match of label.matchAll(tokens)) {
    const [token] = match
    if (token.startsWith("`")) {
      const end = match.index + token.length
      clusters ??= graphemes.segment(label)
      const after = clusters.containing(end)
      if (after && after.index !== end) continue
      if (!width) width = token.length
      else if (width === token.length) width = 0
      continue
    }
    if (!width && token === "]" && label[match.index + 1] === "(") return match.index
    if (token === "[" && fallback >= 0) break
    if (!width || (token !== "[" && token !== "]")) break
  }
  return fallback
}

function inlineParts(line, prose, checkCode) {
  if (!line.includes("`")) return prose(line)
  const parts = []
  let cursor = 0
  let start
  const tokens = /\\.|\[|`+/gu
  for (let token = tokens.exec(line); token; token = tokens.exec(line)) {
    if (token[0].startsWith("\\")) continue
    if (token[0] === "[") {
      if (!start) {
        const link = namedLinkAt(line, token.index)
        if (link) tokens.lastIndex = link.end
      }
      continue
    }
    if (!start) start = token
    else if (token[0] === start[0]) {
      parts.push(prose(line.slice(cursor, start.index)))
      cursor = token.index + token[0].length
      const code = line.slice(start.index, cursor)
      checkCode?.(code, true)
      parts.push(code)
      start = undefined
    }
  }
  parts.push(prose(line.slice(cursor)))
  return parts.join("")
}

function project(text, prose, { checkCode, targetsOnly = false } = {}) {
  const tables = targetsOnly && text.includes("|")
  if (!tables && !text.includes("`") && !text.includes("~~~")) return prose(text)
  const lines = (tables ? text.replaceAll("\r\n", "\n") : text).split("\n")
  const result = []
  let remaining = maxCells
  for (let i = 0; i < lines.length; i++) {
    const fence = readFence(lines, i)
    if (fence) {
      if (!targetsOnly) {
        result.push(prose(lines[i]))
        if (fence.rows.length) checkCode?.(fence.rows.join("\n"), fence.closed)
        if (fence.next > i + 1) result.push(lines.slice(i + 1, fence.next).join("\n"))
      }
      i = fence.next - 1
      continue
    }

    const table = tables && parseTable(lines, i, remaining)
    if (table) {
      remaining -= table.cells.length
      for (const cell of table.cells) inlineParts(cell, prose, checkCode)
      i = table.next - 1
      continue
    }
    result.push(inlineParts(lines[i], prose, checkCode))
  }
  return result.join("\n")
}

export function fileLinkTargets(text) {
  if (!text.includes("](")) return []
  const targets = []
  project(
    text,
    (source) => {
      if (!source.includes("](")) return ""
      const tokens = /\\\\|\\\[|\[/gu
      for (let token = tokens.exec(source); token; token = tokens.exec(source)) {
        if (token[0] !== "[") continue
        const link = namedLinkAt(source, token.index)
        if (!link) continue
        if (!/\s/u.test(link.destination)) targets.push(link.destination)
        tokens.lastIndex = link.end
      }
      return ""
    },
    { targetsOnly: true }
  )
  return targets
}

export function linkLabels(text) {
  if (!text.includes("](")) return text
  const open = /!?\[/gu
  const parts = []
  let cursor = 0
  for (let match = open.exec(text); match; match = open.exec(text)) {
    const link = inertLinkAt(text, open.lastIndex - 1)
    if (!link) continue
    parts.push(text.slice(cursor, match.index), link.body || "Link")
    cursor = link.end
    open.lastIndex = cursor
  }
  parts.push(text.slice(cursor))
  return parts.join("")
}

function inertLinkAt(text, index) {
  const flat = /\[([^[\]\\\n]*)\]\((?:<[^<>\\\n]*>|(?:[^()<>\\\n]|\([^()<>\\\n]*\))*)\)/uy
  flat.lastIndex = index
  const match = flat.exec(text)
  if (!match || match[1].includes("`")) {
    const link = namedLinkAt(text, index)
    if (link || !match) return link
  }
  return { body: match[1], end: flat.lastIndex }
}

export function ambiguousLinks(text, rejectEscapes) {
  if (reference.test(text)) return true
  return rejectEscapes && text.includes("](") && text.includes("\\")
}

export function literalCalls(text) {
  if (!text.includes("](")) return true
  const call = /[\p{L}\p{N}_$)\]]\[(?:[\p{L}\p{N}_$]+|["'][\w-]+["'])\]\([\p{L}\p{N}_$,'"\t -]*\)/gu
  return !text.replace(call, "").includes("](")
}

function literalReferences(code) {
  if (!reference.test(code)) return true
  const withoutSubscripts = code.replace(/[\p{L}\p{N}_$)\]]\[[^[\]\r\n]*\][ \t]*:/gu, "")
  const withoutKeys = withoutSubscripts.replace(/[[{,][ \t\r\n]*\[[^[\]\r\n]*\][ \t]*:/gu, "")
  if (reference.test(withoutKeys)) return false
  return !/\][ \t]*:\s*(?:[.~/\\<#]|\w[\w-]*(?:[.:/\\]))/u.test(code)
}

export function answerLabels(text, strict, stream) {
  if (strict && /\][ \t]*[^\S \t][\s>]*:/u.test(text)) return undefined
  if (!text.includes("](") && !reference.test(text)) return text
  const checkEscapes = stream && text.includes("](")
  function labels(part) {
    if (!strict) return project(part, linkLabels)
    if (checkEscapes && part.includes("\\")) return undefined
    return checkedLabels(part)
  }
  return projectTables(text, labels, labels)
}

function checkedLabels(text) {
  let valid = true
  function prose(part) {
    const visible = linkLabels(part)
    if (reference.test(part) || reference.test(visible) || visible.includes("](")) valid = false
    return visible
  }

  function checkCode(code, closed) {
    if (!closed && ambiguousLinks(code, false)) valid = false
    if (!literalCalls(code) || !literalReferences(code)) valid = false
  }

  const labels = project(text, prose, { checkCode })
  return valid ? labels : undefined
}
