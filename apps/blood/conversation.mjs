import { detailKey } from "./activity.mjs"
import { createQuoteBinder, hasHiddenTag, isMessageUuid, quotedPrompt } from "./quote-tags.mjs"
import { validAttachments } from "./upload-rules.mjs"

const messageLimit = 32
const messageBytes = 8192
const textBudget = 65536
const sessionFields = ["id", "serverId", "projectId", "workspaceId", "createdAt"]
const archiveFields = ["archivedAt", "agentSessionId", "harnessId", "harnessAccountId", "origin"]

export function conversation(expected, page, { streaming = false } = {}) {
  const session = verifiedSession(expected, page)
  if (session.archivedAt || session.isArchived) throw new Error("Chat identity changed")

  const answer = streamingAnswer(page, streaming)
  const rows = settledRows(page.items, liveRow, answer?.bytes ?? 0)
  bindQuotes(rows)
  const lines = rows.map(({ line }) => line)
  if (answer) lines.push(answer.line)
  return { route: session.id, ok: true, lines, ...sessionOptions(session, page.stateUpdates) }
}

export function archivedConversation(expected, page) {
  const session = verifiedSession(expected, page)
  if (!sameArchive(expected, session)) throw new Error("Archived chat identity changed")
  return settledRows(page.items, archivedLine)
}

export function verifiedSession(expected, page) {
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

function streamingAnswer(page, enabled) {
  if (enabled !== true || (page.hasNewer != null && page.hasNewer !== false)) return undefined
  const item = page.items.at(-1)
  if (!isFinalStream(item) || !readable(item)) return undefined
  const message = item.id.toLowerCase()
  if (
    page.items.some(
      (row, i) =>
        i < page.items.length - 1 && isMessageUuid(row.id) && sourceKey(row.id) === message
    )
  )
    return undefined

  if (/\]\s*:/.test(item.text) || (item.text.includes("](") && item.text.includes("\\")))
    return undefined
  const text = displayedMessage(item, linkLabels)?.text
  if (!streamableText(text)) return undefined

  const line = { user: false, text, seconds: -1, message, streaming: true }
  return { line, bytes: Buffer.byteLength(item.text) }
}

function isFinalStream(item) {
  return (
    item?.role === "assistant" &&
    item.isGenerating === true &&
    item.phase === "final" &&
    isMessageUuid(item.id)
  )
}

function streamableText(text) {
  if (!text?.trim()) return false
  if (text.includes("](")) return false
  if (hasHiddenTag(text)) return false
  return !hasHiddenPrefix(text)
}

function hasHiddenPrefix(text, minimum = 0) {
  if (minimum === 0 && /&(?:amp;)*(?:a|am|amp|l|lt)?$/i.test(text)) return true
  const prefix = /(?:<|&(?:amp;)*lt;)\s*(?:\/\s*)?([a-z]*)$/i.exec(text)
  return (
    prefix !== null &&
    prefix[1].length >= minimum &&
    "codevisor-".startsWith(prefix[1].toLowerCase())
  )
}

function settledRows(items, project, reserved = 0) {
  const rows = []
  let budget = textBudget - reserved
  for (const item of items.slice(-messageLimit).toReversed()) {
    if (item.isGenerating !== false) continue
    if (!readable(item)) continue
    const files = userFiles(item)
    const apps = pluginLabels(item)
    if (!item.text.trim() && !files.length && !apps.length) continue
    budget -= Buffer.byteLength(item.text)
    if (budget < 0) break

    const row = project(item, files, apps)
    if (row) rows.push(row)
  }
  return rows.toReversed()
}

function liveRow(item, files, apps) {
  const row = messageRow(item, apps)
  if (!row) return undefined

  const { line } = row
  if (files.length) line.files = files
  if (isMessageUuid(item.id)) line.message = item.id.toLowerCase()
  if (line.user && isMessageUuid(item.messageId)) line.outgoing = item.messageId.toLowerCase()
  const detail = detailKey(item)
  if (detail) line.detail = detail
  return row
}

function archivedLine(item, files, apps) {
  const line = messageRow(item, apps, archivedText)?.line
  if (!line) return undefined

  if (files.length) line.files = files.map(({ name }) => ({ id: "", name, image: false }))
  return line
}

function archivedText(text) {
  return linkLabels(text).replaceAll("](", "] (")
}

function linkLabels(text) {
  const link = /!?\[([^[\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)/gu
  return text.replace(link, (_, title) => title || "Link")
}

function messageRow(item, apps, display = (text) => text) {
  const prompt = displayedMessage(item, display)
  if (!prompt || hasHiddenTag(prompt.text)) return undefined

  const text = apps.length && !prompt.text.trim() ? "" : prompt.text
  const line = { user: item.role === "user", text, seconds: elapsed(item) }
  if (prompt.quotes.length) line.quotes = prompt.quotes.map(({ mark }) => mark)
  if (apps.length) line.apps = apps.map(({ title, tool }) => ({ title, tool }))
  return { item, line, quotes: prompt.quotes }
}

function displayedMessage(item, display) {
  const raw = item.text.toWellFormed()
  if (item.role === "user") return quotedPrompt(raw, display)
  if (hasHiddenTag(raw) || hasHiddenPrefix(raw, 5)) return undefined
  return { text: display(raw), quotes: [] }
}

function userFiles(item) {
  if (
    item.role !== "user" ||
    !item.attachments?.length ||
    !validAttachments(item.attachments) ||
    !item.attachments.every(safeFileName)
  )
    return []
  return item.attachments.map(({ fileId: id, name, kind }) => ({
    id,
    name,
    image: kind === "image"
  }))
}

function safeFileName({ name }) {
  return (
    Buffer.byteLength(name) <= 255 && !/[\p{Cc}\p{Bidi_Control}]/u.test(name) && !hasHiddenTag(name)
  )
}

function answerPhase(item) {
  if (item.phase == null || item.phase === "final") return true
  return (
    item.phase === "commentary" &&
    item.role === "assistant" &&
    item.isGenerating === false &&
    isMessageUuid(item.id) &&
    typeof item.messageId === "string" &&
    item.messageId.trim() !== "" &&
    item.text.trim() !== ""
  )
}

function readable(item) {
  if (
    (item.role !== "user" && item.role !== "assistant") ||
    typeof item.text !== "string" ||
    item.text.length > messageBytes ||
    Buffer.byteLength(item.text) > messageBytes ||
    item.origin != null ||
    item.sentByAgentId != null ||
    item.sentByAgentMachineId != null ||
    item.attribution != null ||
    item.compaction != null ||
    !answerPhase(item) ||
    item.text.includes("<codevisor-event")
  )
    return false
  const resource = item.textResource
  if (resource == null) return true
  return (
    typeof resource.entryKey === "string" &&
    Array.isArray(resource.fields) &&
    resource.fields.every((field) => field != null) &&
    resource.itemId === item.id &&
    /^(?:message::.+|imported-text|text:\d+)$/.test(resource.entryKey) &&
    resource.fields.some(
      (field) =>
        field.name === "text" &&
        field.encoding === "text" &&
        field.sizeBytes === item.text.length * 2
    )
  )
}

function bindQuotes(rows) {
  const visible = new Map()
  for (const { line } of rows) indexSource(visible, line.message, line)

  const bind = createQuoteBinder()
  const earlier = { user: new Map(), assistant: new Map() }
  for (const { item, line, quotes } of rows) {
    for (const quote of quotes) {
      const target = earlier[quote.role].get(sourceKey(quote.message))
      if (!target?.message) continue
      if (visible.get(target.message) === target) bind(quote, target)
    }
    indexSource(earlier[item.role], item.id, line)
    if (line.user) indexSource(earlier.user, item.messageId, line)
  }
}

function indexSource(index, id, line) {
  if (typeof id !== "string" || id.length > messageBytes) return
  const key = sourceKey(id)
  if (index.get(key) === line) return
  index.set(key, index.has(key) ? null : line)
}

function sourceKey(id) {
  return id.replace(/[A-Z]/g, (letter) => letter.toLowerCase())
}

function elapsed(item) {
  if (item.role !== "assistant") return -1
  const duration = Date.parse(item.endedAt) - Date.parse(item.startedAt)
  return Number.isFinite(duration) && duration >= 0 ? Math.floor(duration / 1000) : -1
}

function label(value) {
  if (typeof value !== "string" || value.length > 256 || /\p{Cc}/u.test(value)) return ""
  if (hasHiddenTag(value)) return ""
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
