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
