import { hasHiddenTag } from "./quote-tags.mjs"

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

export function toolSummary(payload) {
  const title = clean(payload.title)
  if (!title) return undefined
  const kind = descriptions.has(payload.kind) ? payload.kind : "other"
  const failed = payload.status === "failed"
  return { kind, text: title, failed, ...integration(payload, title, failed) }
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

function clean(text) {
  if (typeof text !== "string" || text.length > 256) return ""
  if (/[\p{Cc}\p{Cs}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(text) || hasHiddenTag(text)) return ""
  return text.trim()
}

const gateway =
  /^(?:mcp__codevisor__|codevisor__|codevisor[._]|mcp__herdman__|herdman[._])(execute|skills)$/
const integrationIcon = "puzzlepiece.extension"
const settledStatuses = new Set(["completed", "failed", "cancelled"])
const builtinIcons = new Map([
  ["browser", "globe"],
  ["computer", "display"],
  ["codevisor", "codevisor.mark"]
])

function integration(payload, title, failed) {
  const key = title.toLowerCase()
  if (key.replaceAll("_", "") === "toolsearch")
    return { integration: "search", text: "Searched available tools", icon: "magnifyingglass" }

  const operation = gateway.exec(key)?.[1]
  const execution = payload._meta?.codevisorExecution ?? payload.meta?.codevisorExecution
  const host = key === "execute" && execution
  if (operation === "execute" || host) return workflowSummary(payload, execution, failed)

  const skill = payload._meta?.codevisorSkill ?? payload.meta?.codevisorSkill
  const explicit = operation === "skills"
  if (explicit || skill) return skillSummary(payload, skill, failed, explicit)
  return undefined
}

function skillSummary(payload, skill, failed, explicit) {
  const name = clean(payload.rawInput?.name ?? skill?.name)
  const error = failed || skill?.ok === false
  let text = error ? "Couldn’t list skills" : "Listed skills"
  if (name) text = (error ? "Couldn’t read the " : "Read the ") + name + " skill"
  const confirmed = explicit || (skill?.ok === true && clean(skill.name) === name)
  const guide = confirmed && Boolean(name) && !error && payload.status === "completed"
  return { integration: "skills", text, icon: "book", standalone: true, guide }
}

function workflowSummary(payload, execution, failed) {
  const detail = payload.rawInput?.description ?? execution?.description
  const text = typeof detail === "string" ? clean(detail.split(/\r?\n/, 1)[0]) : ""
  const icon = workflowIcon(execution, payload.status)
  const workflow = { integration: "execute", state: execution?.state, icon }
  if (!text) return { ...workflow, text: "Ran an integration workflow" }
  const error = failed || execution?.state === "failed"
  return { ...workflow, text: text + (error ? " — failed" : ""), standalone: true }
}

function workflowIcon(execution, status) {
  const icon = executionIcon(execution?.icon)
  const active = executionIcon(execution?.activeIcon)
  if (settledStatuses.has(status)) return icon ?? active
  return active ?? icon
}

function executionIcon(ref) {
  switch (ref?.kind) {
    case "site":
      return nonemptyString(ref.origin) ? "globe" : undefined
    case "mcp":
      return nonemptyString(ref.serverId) ? "point.3.connected.trianglepath.dotted" : undefined
    case "app":
      return nonemptyString(ref.bundleId) ? "display" : undefined
    case "builtin":
      if (typeof ref.id !== "string") return undefined
      return builtinIcons.get(ref.id) ?? integrationIcon
    default:
      return undefined
  }
}

function nonemptyString(value) {
  return typeof value === "string" && value.length > 0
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
  const one = calls.length === 1
  const first = calls[0]
  if (one && (first.standalone || first.result)) return standalone(first)

  const counts = new Map()
  for (const { kind } of calls) counts.set(kind, (counts.get(kind) ?? 0) + 1)
  const all = calls.every((call) => call.integration)
  const kind = all
    ? "integration"
    : [...counts.keys()].toSorted((a, b) => counts.get(b) - counts.get(a))[0]
  let text = describe(counts)
  if (all) text = one ? "Used an integration tool" : "Used " + calls.length + " integration tools"
  const step = { kind, text, failed: calls.some((call) => call.failed), labels: [] }
  if (one && first.text === text) return withCallDetails(step, first)
  step.labels = calls.map((call) => toolLabel(call, kind))
  return step
}

function standalone(call) {
  const kind = call.integration ? "integration" : call.kind
  const step = { kind, text: call.text, failed: call.failed, labels: [] }
  if (call.icon) step.icon = call.icon
  return withCallDetails(step, call)
}

function toolLabel(call, groupKind) {
  const label = { text: call.text, failed: call.failed }
  if (call.integration) label.icon = call.icon ?? integrationIcon
  else if (call.kind !== groupKind) label.kind = call.kind
  return withCallDetails(label, call)
}

function withCallDetails(row, call) {
  if (call.agent) row.agent = call.agent
  if (call.result) row.result = call.result
  if (call.toolCallId) row.tool_id = call.toolCallId
  return row
}
