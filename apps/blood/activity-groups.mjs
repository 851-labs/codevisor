const descriptions = new Map([
  ["read", ["read a file", "read # files"]],
  ["search", ["searched code", "searched code"]],
  ["web_search", ["searched the web", "ran # web searches"]],
  ["execute", ["ran a command", "ran # commands"]],
  ["edit", ["edited a file", "edited # files"]],
  ["fetch", ["fetched a resource", "fetched # resources"]],
  ["delete", ["deleted a file", "deleted # files"]],
  ["move", ["moved a file", "moved # files"]],
  ["agent", ["ran an agent", "ran # agents"]],
  ["question", ["asked a question", "asked # questions"]],
  ["other", ["ran a tool", "ran # tools"]]
])

function clean(text) {
  if (
    typeof text !== "string" ||
    text.length > 256 ||
    /\p{Cc}/u.test(text) ||
    text.includes("<codevisor-")
  )
    return ""
  return text.trim().toWellFormed()
}

function integration(payload, title, failed) {
  const key = title.toLowerCase()
  if (key.replaceAll("_", "") === "toolsearch") return { text: "Searched available tools" }
  const prefix =
    /^(?:mcp__codevisor__|codevisor__|codevisor[._]|mcp__herdman__|herdman[._])(execute|skills)$/.exec(
      key
    )
  const operation = prefix?.[1] ?? (payload.meta?.codevisorSkill ? "skills" : null)
  if (operation === "skills") {
    const name = clean(payload.rawInput?.name ?? payload.meta?.codevisorSkill?.name)
    const error = failed || payload.meta?.codevisorSkill?.ok === false
    if (!name)
      return {
        text: error ? "Couldn’t list skills" : "Listed skills",
        standalone: true,
        icon: "book"
      }
    return {
      text: (error ? "Couldn’t read the " : "Read the ") + name + " skill",
      icon: "book",
      standalone: true
    }
  }
  if (operation === "execute" || (key === "execute" && payload.meta?.codevisorExecution)) {
    const detail = payload.rawInput?.description ?? payload.meta?.codevisorExecution?.description
    const text = typeof detail === "string" ? clean(detail.split(/\r?\n/, 1)[0]) : ""
    if (!text) return { text: "Ran an integration workflow" }
    return { text: text + (failed ? " — failed" : ""), standalone: true }
  }
  return undefined
}

export function toolSummary(payload) {
  const title = clean(payload.title)
  if (!title) return undefined
  const kind = descriptions.has(payload.kind) ? payload.kind : "other"
  const failed = payload.status === "failed"
  const display = integration(payload, title, failed)
  if (display) return { kind, failed, integration: true, ...display }
  return { kind, text: title, failed }
}

function describe(counts) {
  const phrases = Array.from(counts, ([type, count]) =>
    descriptions.get(type)[count === 1 ? 0 : 1].replace("#", String(count))
  )
  const last = phrases.pop()
  const text = !phrases.length
    ? last
    : phrases.join(", ") + (phrases.length === 1 ? " and " : ", and ") + last
  return text[0].toUpperCase() + text.slice(1)
}

function group(calls) {
  const counts = new Map()
  for (const { kind } of calls) counts.set(kind, (counts.get(kind) ?? 0) + 1)
  const all = calls.every((call) => call.integration)
  const one = calls.length === 1
  const kind = all
    ? "integration"
    : [...counts.keys()].toSorted((a, b) => counts.get(b) - counts.get(a))[0]
  let text = describe(counts)
  if (all) {
    text = one ? "Used an integration tool" : "Used " + calls.length + " integration tools"
    if (one && calls[0].standalone) text = calls[0].text
  }
  const labels =
    one && calls[0].text === text
      ? []
      : calls.map((call) => ({
          text: call.text,
          failed: call.failed,
          ...(call.integration ? { icon: call.icon ?? "puzzlepiece.extension" } : {})
        }))
  return { kind, text, failed: calls.some((call) => call.failed), labels }
}

export function workedSteps(entries) {
  const result = []
  let tools = []
  for (const entry of entries) {
    if (entry.kind === "commentary" || entry.kind === "agent") {
      if (tools.length) result.push(group(tools))
      tools = []
      result.push(entry.kind === "commentary" ? entry : group([entry]))
    } else tools.push(entry)
  }
  if (tools.length) result.push(group(tools))
  return result
}
