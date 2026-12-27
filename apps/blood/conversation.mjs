import { detailKey } from "./activity.mjs"
import { validAttachments } from "./upload-rules.mjs"

const messageId = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i
const messageLimit = 32
const textBudget = 65536
const sessionFields = ["id", "serverId", "projectId", "workspaceId", "createdAt"]
const archiveFields = ["archivedAt", "agentSessionId", "harnessId", "harnessAccountId", "origin"]

export function conversation(expected, page) {
  const session = verifiedSession(expected, page)
  if (session.archivedAt || session.isArchived) throw new Error("Chat identity changed")

  const lines = conversationLines(page.items, liveLine)
  bindQuotes(lines)
  return { route: session.id, ok: true, lines, ...sessionOptions(session, page.stateUpdates) }
}

export function archivedConversation(expected, page) {
  const session = verifiedSession(expected, page)
  if (!sameArchive(expected, session)) throw new Error("Archived chat identity changed")
  return conversationLines(page.items, archivedLine)
}

function verifiedSession(expected, page) {
  const session = page?.session
  if (!session || sessionFields.some((key) => session[key] !== expected[key]))
    throw new Error("Chat identity changed")
  if (!Array.isArray(page.items) || page.items.some((item) => item?.sessionId !== session.id))
    throw new Error("Chat identity changed")
  return session
}

function sameArchive(expected, session) {
  return (
    expected.isArchived === true &&
    session.isArchived === true &&
    typeof expected.archivedAt === "string" &&
    expected.archivedAt.length > 0 &&
    typeof expected.agentSessionId === "string" &&
    expected.agentSessionId.trim() !== "" &&
    archiveFields.every((key) => session[key] === expected[key])
  )
}

function conversationLines(items, project) {
  const lines = []
  let budget = textBudget
  for (const item of items.slice(-messageLimit).toReversed()) {
    const files = userFiles(item)
    if (!readable(item, files)) continue
    budget -= Buffer.byteLength(item.text)
    if (budget < 0) break

    const line = project(item, files)
    if (line) lines.unshift(line)
  }
  return lines
}

function liveLine(item, files) {
  const line = messageLine(item, item.text.toWellFormed())
  if (!line) return undefined

  if (files.length) line.files = files
  if (typeof item.id === "string" && messageId.test(item.id)) line.message = item.id.toLowerCase()
  if (line.user && typeof item.messageId === "string" && messageId.test(item.messageId))
    line.outgoing = item.messageId.toLowerCase()
  const detail = detailKey(item)
  if (detail) line.detail = detail
  return line
}

function archivedLine(item, files) {
  const line = messageLine(item, archivedText(item.text))
  if (!line) return undefined

  if (files.length) line.files = files.map(({ name }) => ({ id: "", name, image: false }))
  if (line.quotes) {
    line.quotes = line.quotes.map(({ start, end, label: text }) => ({ start, end, label: text }))
  }
  return line
}

function archivedText(text) {
  const link = /!?\[([^[\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)/gu
  return text
    .toWellFormed()
    .replace(link, (_, title) => title || "Link")
    .replaceAll("](", "] (")
}

function messageLine(item, raw) {
  const user = item.role === "user"
  const { text, quotes } = user ? prompt(raw) : { text: raw }
  if (/<\/?codevisor-quote/i.test(text)) return undefined

  const line = { user, text, seconds: elapsed(item) }
  if (quotes?.length) line.quotes = quotes
  const apps = pluginLabels(item)
  if (apps.length) line.apps = apps.map(({ title, tool }) => ({ title, tool }))
  return line
}

function userFiles(item) {
  if (
    item.role !== "user" ||
    !item.attachments?.length ||
    !validAttachments(item.attachments) ||
    !item.attachments.every(
      (a) => Buffer.byteLength(a.name) <= 255 && !/[\p{Cc}\p{Bidi_Control}]/u.test(a.name)
    )
  )
    return []
  return item.attachments.map(({ fileId: id, name, kind }) => ({
    id,
    name,
    image: kind === "image"
  }))
}

function readable(item, files) {
  if (
    (item.role !== "user" && item.role !== "assistant") ||
    typeof item.text !== "string" ||
    (!item.text.trim() && !files.length) ||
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

function prompt(source) {
  const tags =
    /<codevisor-quote (?:role="(assistant|user)" )?message="([\da-f-]{36})">([^<>]+)<\/codevisor-quote>/gi
  const quotes = []
  let text = ""
  let cursor = 0
  for (const match of source.matchAll(tags)) {
    const [tag, role, id, body] = match
    if (!messageId.test(id)) continue
    const snippet = Array.from(
      body
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&amp;", "&")
        .trim()
        .replace(/\s+/gu, " ")
    )
    if (!snippet.length) continue
    const excerpt = snippet.slice(0, 80).join("") + (snippet.length > 80 ? "…" : "")
    text += source.slice(cursor, match.index)
    const start = Buffer.byteLength(text)
    text += "“" + excerpt + "”"
    quotes.push({
      start,
      end: Buffer.byteLength(text),
      label: excerpt,
      source: id.toLowerCase(),
      role: role?.toLowerCase()
    })
    cursor = match.index + tag.length
  }
  return { text: text + source.slice(cursor), quotes }
}

function bindQuotes(lines) {
  const targets = new Map()
  for (const [index, line] of lines.entries()) {
    if (!line.message) continue
    targets.set(line.message, targets.has(line.message) ? null : index)
  }
  for (const [index, line] of lines.entries()) {
    for (const quote of line.quotes ?? []) {
      const target = targets.get(quote.source)
      if (
        target == null ||
        target >= index ||
        (quote.role && (quote.role === "user") !== lines[target].user)
      )
        delete quote.source
      delete quote.role
    }
  }
}

function elapsed(item) {
  if (item.role !== "assistant") return -1
  const duration = Date.parse(item.endedAt) - Date.parse(item.startedAt)
  return Number.isFinite(duration) && duration >= 0 ? Math.floor(duration / 1000) : -1
}

function label(value) {
  if (typeof value !== "string" || value.length > 256 || /\p{Cc}/u.test(value)) return ""
  return value.trim().toWellFormed()
}

function pluginLabels(item) {
  if (item.role !== "assistant" || !Array.isArray(item.apps)) return []
  const result = []
  for (const app of item.apps.slice(0, 16)) {
    const view = label(app?.viewId)
    const provider = label(app?.serverId)
    const title = label(app?.serverName)
    if (!view || !provider || !title || !/^ui:\/\/\S/.test(label(app?.resourceUri))) continue
    if (app?.machineId != null && !label(app.machineId)) continue
    if (result.some((entry) => entry.view === view)) continue
    result.push({ view, title, tool: label(app.toolName) })
  }
  return result
}

function sessionOptions(session, updates) {
  const latest = Array.isArray(updates)
    ? updates.findLast((update) => update?.sessionUpdate === "config_option_update")
    : null
  function current(category) {
    const field = Array.isArray(latest?.configOptions)
      ? latest.configOptions.find((option) => option?.category === category)
      : null
    const id = label(field?.currentValue) || label(session.configSelections?.[category])
    if (!id) return ""
    const selected = Array.isArray(field?.options)
      ? field.options.find((option) => option?.value === id)
      : null
    return label(selected?.name) || id
  }
  return {
    harness: label(session.harnessId),
    model: current("model"),
    effort: current("thought_level")
  }
}
