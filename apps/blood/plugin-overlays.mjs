export function disabledNames(document, serverId) {
  if (document?.namespace !== "mcp-overlays" || !Array.isArray(document.entries)) return undefined
  const prefix = "enable|" + serverId + "|"
  const names = new Set()
  for (const entry of document.entries) {
    if (entry?.deleted === true || entry?.value?.enabled !== false) continue
    if (typeof entry.key !== "string") return undefined
    if (entry.key.startsWith(prefix)) names.add(entry.key.slice(prefix.length))
  }
  names.delete("Codevisor")
  return names
}
