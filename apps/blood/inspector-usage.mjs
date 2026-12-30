import { publicSource } from "./conversation-visibility.mjs"
import { publicText } from "./question-fields.mjs"
import { timestamp, validId } from "./records.mjs"

export function inspectorContext(raw) {
  if (!visible(raw)) return undefined
  const { totalTokens: total, maxTokens: limit } = raw
  if (!count(total) || !count(limit) || limit < 1) return undefined
  if (!optionalString(raw.model)) return undefined

  const categories = rows(raw.categories, categoryNames.size, category)
  const tools = rows(raw.mcpTools, 512, tool)
  if (!categories || !tools) return undefined

  return { total, limit, categories: categories.toSorted(categoryOrder), tools }
}

export function inspectorLimits(raw, session) {
  if (!visible(raw) || raw.state !== "available" || !sameAccount(raw, session)) return undefined
  if (!timestamp(raw.fetchedAt) || !validDetails(raw)) return undefined

  const plan = raw.plan ?? ""
  if (raw.plan !== undefined && !knownPlan(plan)) return undefined

  const windows = rows(raw.windows, windowLimit, usageWindow)
  if (!windows?.length || !uniqueWindowIds(raw.windows)) return undefined

  const credits = creditText(raw.credits)
  if (credits === undefined) return undefined
  return { plan, windows, credits }
}

const windowLimit = 32

function rows(source, limit, project) {
  if (!Array.isArray(source) || source.length > limit) return undefined

  const names = new Set()
  const result = []
  for (const item of source) {
    if (!visible(item)) return undefined
    const row = project(item)
    if (!row || names.has(row.name)) return undefined
    names.add(row.name)
    result.push(row)
  }
  return result
}

const restricted =
  /^(?:is)?(?:secret|sensitive|confidential|redacted|private|hidden|internal|incomplete|clipped|partial|truncated)$/i

function visible(value) {
  if (!publicSource(value)) return false
  for (const source of [value, value.meta, value._meta, value.metadata]) {
    if (source == null) continue
    if (Object.keys(source).some((key) => restricted.test(key) && source[key] !== false))
      return false
  }
  return true
}

function count(value) {
  return Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER
}

function optionalString(value) {
  return value === undefined || typeof value === "string"
}

const categoryNames = new Set([
  "Messages",
  "Input",
  "Cached input",
  "Output",
  "Reasoning",
  "System tools",
  "System tools (deferred)",
  "Compact buffer",
  "MCP tools",
  "MCP tools (deferred)",
  "System prompt",
  "Memory files",
  "Custom agents",
  "Skills",
  "MCP server instructions",
  "Slash commands",
  "Autocompact buffer",
  "Free space"
])

function category({ name, tokens, color, isDeferred = false }) {
  if (!categoryNames.has(name) || !count(tokens)) return undefined
  if (!optionalString(color) || typeof isDeferred !== "boolean") return undefined
  return { name, tokens, deferred: isDeferred }
}

function categoryOrder(left, right) {
  const difference = rank(left) - rank(right)
  if (difference || left.deferred) return difference
  return right.tokens - left.tokens
}

function rank(row) {
  if (row.deferred) return 3
  if (row.name === "Free space") return 2
  if (row.name === "Autocompact buffer" || row.name === "Compact buffer") return 1
  return 0
}

function tool({ name, serverName: server, tokens, isLoaded = false }) {
  if (!validId(server) || !validId(name) || !name.startsWith("mcp__" + server + "__"))
    return undefined
  const command = name.slice(server.length + 7)
  if (!/^[a-z][a-z0-9_]{0,85}$/i.test(command) || !publicText(command) || !publicText(server))
    return undefined
  if (!count(tokens) || typeof isLoaded !== "boolean") return undefined
  return { name, server, tokens, loaded: isLoaded }
}

function sameAccount(raw, session) {
  if (!validId(session?.harness) || raw.harnessId !== session.harness) return false
  if (session.account !== undefined && !validId(session.account)) return false
  return raw.accountId === session.account
}

function validDetails(raw) {
  return [raw.accountLabel, raw.accountEmail, raw.detail, raw.plan].every(optionalString)
}

const plans =
  /^(?:(?:ChatGPT |Claude |Cursor )?(?:free|go|plus|pro\+?|max(?: (?:5|20)x)?|team|teams|business|enterprise|edu|ultra)|SuperGrok(?: Heavy)?)$/i

function knownPlan(plan) {
  return plan.length <= 32 && plans.test(plan)
}

const windowNames = new Set([
  "Primary limit",
  "Secondary limit",
  "Session",
  "Session limit",
  "Weekly limit",
  "Weekly OAuth apps",
  "Extra usage",
  "Weekly usage",
  "Monthly usage",
  "Included usage",
  "Auto",
  "API models",
  "Credits",
  "Weekly credits",
  "Monthly credits",
  "Gemini Models · 5-hour",
  "Gemini Models · Weekly",
  "Claude and GPT models · 5-hour",
  "Claude and GPT models · Weekly"
])

const durationWindow = /^[1-9]\d{0,3}-(?:hour|day) limit$/
const modelWindow = /^Weekly (?:Claude )?(?:Fable|Opus|Sonnet|Haiku)(?: \d{1,2}(?:\.\d{1,2})?)?$/

function knownWindow(name) {
  if (typeof name !== "string" || name.length > 48) return false
  return windowNames.has(name) || durationWindow.test(name) || modelWindow.test(name)
}

function uniqueWindowIds(windows) {
  return new Set(windows.map((window) => window.id)).size === windows.length
}

function usageWindow({ id, label: name, usedPercent, durationMinutes, resetsAt }) {
  if (!validId(id) || !knownWindow(name) || !Number.isFinite(usedPercent)) return undefined
  if (durationMinutes !== undefined && (!count(durationMinutes) || durationMinutes === 0))
    return undefined

  const reset = resetSeconds(resetsAt)
  if (reset === undefined) return undefined
  const percent = Math.min(100, Math.max(0, usedPercent))
  return { name, percent, minutes: durationMinutes ?? 0, reset }
}

function resetSeconds(value) {
  if (value === undefined) return 0
  if (!timestamp(value)) return undefined
  return Math.max(0, Math.floor(Date.parse(value) / 1000))
}

function creditText(credits) {
  if (credits === undefined) return ""
  if (!visible(credits)) return undefined
  const { hasCredits, unlimited, balance } = credits
  if (typeof hasCredits !== "boolean" || typeof unlimited !== "boolean") return undefined
  if (!optionalString(balance)) return undefined
  if (unlimited) return "Unlimited"
  if (!hasCredits) return ""
  if (balance === undefined) return "Available"
  if (!/^\$?\d{1,12}(?:\.\d{1,8})?$/.test(balance)) return undefined
  if (balance.startsWith("$")) return balance
  return Number(balance).toLocaleString("en-US", { maximumFractionDigits: 2 })
}

export function contextSummary(value) {
  if (!visible(value) || !count(value.used) || !count(value.size) || value.size < 1)
    return undefined
  return { total: value.used, limit: value.size, categories: [], tools: [] }
}

export function availableContext(raw) {
  if (!visible(raw)) return undefined
  const { categories, mcpTools } = raw
  if (
    !Array.isArray(categories) ||
    !Array.isArray(mcpTools) ||
    categories.length > 128 ||
    mcpTools.length > 4096
  )
    return undefined
  if (!categories.every(visible) || !mcpTools.every(visible)) return undefined
  const known = categories.filter((item) => category(item))
  const tools = mcpTools.filter((item) => tool(item)).slice(0, 512)
  return (
    inspectorContext({ ...raw, categories: known, mcpTools: tools }) ??
    contextSummary({ used: raw.totalTokens, size: raw.maxTokens })
  )
}
