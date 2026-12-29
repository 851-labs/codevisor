const reference = /\]\s*:/u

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

export function namedLinkAt(text, index) {
  if (text[index - 1] === "!") return undefined
  const pattern = /\[([^[\]\\\r\n]+)\]\(([^\p{Cc} ()<>\\]+)\)/uy
  pattern.lastIndex = index
  const match = pattern.exec(text)
  if (!match) return undefined
  const [raw, body, destination] = match
  if (Buffer.byteLength(raw) > 1536 || Buffer.byteLength(destination) > 1024) return undefined
  return { body, end: pattern.lastIndex }
}

function inlineParts(line, prose, literal) {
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
      parts.push(literal(line.slice(start.index, cursor), true))
      start = undefined
    }
  }
  parts.push(prose(line.slice(cursor)))
  return parts.join("")
}

function project(text, prose, literal) {
  if (!text.includes("`") && !text.includes("~~~")) return prose(text)
  const lines = text.split("\n")
  const result = []
  for (let i = 0; i < lines.length; i++) {
    const open = fenceStart(lines[i])
    if (!open) {
      result.push(inlineParts(lines[i], prose, literal))
      continue
    }

    result.push(prose(lines[i]))
    const first = ++i
    while (i < lines.length && !closesFence(lines[i].trim(), open)) i++
    if (i > first) result.push(literal(lines.slice(first, i).join("\n"), i < lines.length))
    if (i < lines.length) result.push(lines[i])
  }
  return result.join("\n")
}

export function fileLinkSource(text) {
  if (!text.includes("](")) return ""
  return project(
    text,
    (prose) => prose,
    () => "\n"
  )
}

export function linkLabels(text) {
  const link = /!?\[([^[\]\\\n]*)\]\((?:[^()\\\n]|\([^()\\\n]*\))*\)/gu
  return text.replace(link, (_, title) => title || "Link")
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
  if (!strict) return linkLabels(text)
  if (!text.includes("](") && !reference.test(text)) return text
  if (stream && text.includes("](") && text.includes("\\")) return undefined
  if (/\][ \t]*[^\S \t]\s*:/u.test(text)) return undefined

  let valid = true
  const labels = project(
    text,
    (part) => {
      const visible = linkLabels(part)
      if (reference.test(part) || reference.test(visible) || visible.includes("](")) valid = false
      return visible
    },
    (code, closed) => {
      if (!closed && ambiguousLinks(code, false)) valid = false
      if (!literalCalls(code) || !literalReferences(code)) valid = false
      return code
    }
  )
  return valid ? labels : undefined
}
