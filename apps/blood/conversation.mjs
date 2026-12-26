function readable(item) {
  if (
    (item.role !== "user" && item.role !== "assistant") ||
    typeof item.text !== "string" ||
    !item.text.trim() ||
    item.origin != null ||
    item.sentByAgentId != null ||
    item.sentByAgentMachineId != null ||
    item.attribution != null ||
    item.compaction != null ||
    item.isGenerating !== false ||
    (item.phase != null && item.phase !== "final") ||
    item.text.includes("<codevisor-event") ||
    Buffer.byteLength(item.text) > 8192
  )
    return false
  const resource = item.textResource
  if (resource == null) return true
  return (
    resource.itemId === item.id &&
    /^(?:message::.+|imported-text|text:\d+)$/.test(resource.entryKey) &&
    resource.fields?.some(
      (field) =>
        field.name === "text" &&
        field.encoding === "text" &&
        field.sizeBytes === item.text.length * 2
    )
  )
}

function prompt(text) {
  return text.replace(
    /<codevisor-quote (?:role="(?:assistant|user)" )?message="[\da-f-]{36}">([^<>]+)<\/codevisor-quote>/gi,
    (_, body) => {
      const snippet = Array.from(
        body
          .replaceAll("&lt;", "<")
          .replaceAll("&gt;", ">")
          .replaceAll("&amp;", "&")
          .trim()
          .replace(/\s+/gu, " ")
      )
      return "“" + snippet.slice(0, 80).join("") + (snippet.length > 80 ? "…" : "") + "”"
    }
  )
}

function elapsed(item) {
  if (item.role !== "assistant") return -1
  const duration = Date.parse(item.endedAt) - Date.parse(item.startedAt)
  return Number.isFinite(duration) && duration >= 0 ? Math.floor(duration / 1000) : -1
}

export function conversation(expected, page) {
  const session = page.session
  if (
    !session ||
    session.archivedAt ||
    session.isArchived ||
    ["id", "serverId", "projectId", "workspaceId", "createdAt"].some(
      (k) => session[k] !== expected[k]
    ) ||
    !Array.isArray(page.items) ||
    page.items.some((item) => item.sessionId !== session.id)
  )
    throw new Error("Chat identity changed")
  const lines = []
  let budget = 65536
  for (const item of page.items.slice(-32).toReversed()) {
    if (!readable(item)) continue
    budget -= Buffer.byteLength(item.text)
    if (budget < 0) break
    const user = item.role === "user"
    const text = user ? prompt(item.text) : item.text
    if (text.includes("<codevisor-quote")) continue
    lines.unshift({ user, text: text.toWellFormed(), seconds: elapsed(item) })
  }
  return { session: session.id, ok: true, lines }
}
