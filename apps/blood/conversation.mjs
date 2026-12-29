import { detailKey } from "./activity.mjs"
import { createQuoteBinder, hasHiddenTag, isMessageUuid, quotedPrompt } from "./quote-tags.mjs"
import { validAttachments } from "./upload-rules.mjs"

const messageLimit = 32
const messageBytes = 8192
const answerUnits = 24_000
const inlineBytes = 16 * 1024
const textBudget = 65536
const readerLimit = 1024 * 1024
const envelopeReserve = 96 * 1024
const fileLinkReserve = 288 * 1024
const clippingNotice = "\n\n… (response truncated)"
const noticeBytes = Buffer.byteLength(clippingNotice)
const settledPrefix = 5
const utf8 = new TextEncoder()
const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" })
const sessionFields = ["id", "serverId", "projectId", "workspaceId", "createdAt"]
const archiveFields = ["archivedAt", "agentSessionId", "harnessId", "harnessAccountId", "origin"]

export function conversation(expected, page, { streaming = false } = {}) {
  const session = verifiedSession(expected, page)
  if (session.archivedAt || session.isArchived) throw new Error("Chat identity changed")

  const answer = streamingAnswer(page, streaming)
  const { rows, truncated } = settledRows(page, "live", answer)
  bindQuotes(rows)
  const lines = rows.map(({ line }) => line)
  if (answer) lines.push(answer.line)
  const options = sessionOptions(session, page.stateUpdates)
  const reply = { route: session.id, ok: true, lines, ...options }
  if (truncated) reply.truncated = true
  return reply
}

export function archivedConversation(expected, page) {
  const session = verifiedSession(expected, page)
  if (!sameArchive(expected, session)) throw new Error("Archived chat identity changed")
  return settledRows(page, "archive").rows.map(({ line }) => line)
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
  if (!isFinalStream(item)) return undefined
  const message = item.id.toLowerCase()
  if (
    page.items.some(
      (row, i) =>
        i < page.items.length - 1 && isMessageUuid(row.id) && sourceKey(row.id) === message
    )
  )
    return undefined

  const text = displayedMessage(page, page.items.length - 1, "stream", textBudget)?.text
  if (!text?.trim()) return undefined

  const line = { user: false, text, seconds: -1, message, streaming: true }
  return { line, bytes: Math.max(Buffer.byteLength(item.text), Buffer.byteLength(text)) }
}

function isFinalStream(item) {
  return (
    item?.role === "assistant" &&
    item.isGenerating === true &&
    item.phase === "final" &&
    isMessageUuid(item.id)
  )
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

function settledRows(page, mode, answer) {
  const rows = []
  let truncated = false
  let budget = textBudget - (answer?.bytes ?? 0)
  let available = readerLimit - envelopeReserve - wireSize(page.session.id)
  let links = 0
  if (answer) available -= wireSize(answer.line)

  const first = Math.max(0, page.items.length - messageLimit)
  for (let index = page.items.length - 1; index >= first; index--) {
    const item = page.items[index]
    if (item.isGenerating !== false) continue
    const prompt = displayedMessage(page, index, mode, budget)
    if (!prompt) continue
    const row = messageRow(item, prompt, mode)
    if (!row) continue

    budget -= Buffer.byteLength(row.line.text)
    available -= wireSize(row.line)
    if (!row.line.user && row.line.text.includes("](")) links = fileLinkReserve
    if (budget < 0 || available < links) {
      truncated = true
      break
    }
    rows.push(row)
    if (prompt.clipped) truncated = true
  }
  return { rows: rows.toReversed(), truncated }
}

function wireSize(value) {
  return Buffer.byteLength(JSON.stringify(value)) + 1
}

function messageRow(item, prompt, mode) {
  const files = userFiles(item)
  const apps = pluginLabels(item)
  if (!prompt.text.trim() && !files.length && !apps.length) return undefined

  const text = apps.length && !prompt.text.trim() ? "" : prompt.text
  const line = { user: item.role === "user", text, seconds: elapsed(item) }
  if (prompt.quotes.length) line.quotes = prompt.quotes.map(({ mark }) => mark)
  if (apps.length) line.apps = apps.map(({ title, tool }) => ({ title, tool }))
  if (mode === "live") addLiveFields(line, item, files)
  else if (files.length) line.files = files.map(({ name }) => ({ id: "", name, image: false }))
  return { item, line, quotes: prompt.quotes }
}

function addLiveFields(line, item, files) {
  if (files.length) line.files = files
  if (isMessageUuid(item.id)) line.message = item.id.toLowerCase()
  if (line.user && isMessageUuid(item.messageId)) line.outgoing = item.messageId.toLowerCase()
  const detail = detailKey(item)
  if (detail) line.detail = detail
}

function displayedMessage(page, index, mode, budget = messageBytes) {
  const item = page.items[index]
  if (!readable(item)) return undefined

  const bytes = Buffer.byteLength(item.text)
  const extended = bytes > messageBytes
  if (extended && item.role !== "assistant") return undefined
  if (extended && item.isGenerating && !completeStream(page, item, bytes)) return undefined
  if (!publicSnapshot(page, index)) return undefined
  if (item.role === "user") return userPrompt(item.text, mode === "archive")

  return displayedAnswer(item.text, bytes, mode, budget)
}

function completeStream(page, item, bytes) {
  return (
    bytes <= textBudget &&
    Array.isArray(page.conversation) &&
    item.textResource != null &&
    Number.isSafeInteger(item.textRevision) &&
    item.textRevision >= 0 &&
    Number.isSafeInteger(item.textGeneration) &&
    item.textGeneration >= 0
  )
}

function displayedAnswer(raw, bytes, mode, budget) {
  const extended = bytes > messageBytes
  const strict = mode !== "live" || extended
  const labels = publicAnswer(raw, mode, strict)
  if (labels === undefined) return undefined

  const inert = mode !== "live" || bytes > inlineBytes || (extended && bytes > budget)
  const text = inert ? labels : raw
  const canClip = extended && budget > noticeBytes && text.trim() !== ""
  if (canClip && Buffer.byteLength(text) > budget) return answerPreview(text, budget)
  return { text, quotes: [] }
}

function userPrompt(text, inert) {
  if (inert && ambiguousLinks(text, true)) return undefined
  const prompt = quotedPrompt(text, inert ? linkLabels : (value) => value)
  if (!prompt || hiddenAnswer(prompt.text, settledPrefix)) return undefined
  if (inert && prompt.text.includes("](")) return undefined
  return prompt
}

function ambiguousLinks(text, rejectEscapes) {
  if (/\]\s*:/.test(text)) return true
  return rejectEscapes && text.includes("](") && text.includes("\\")
}

function linkLabels(text) {
  const link = /!?\[([^[\]\\\n]*)\]\((?:[^()\\\n]|\([^()\\\n]*\))*\)/gu
  return text.replace(link, (_, title) => title || "Link")
}

function publicAnswer(text, mode, strict) {
  if (strict && ambiguousLinks(text, mode === "stream")) return undefined
  if (strict && /\p{Bidi_Control}/u.test(text)) return undefined
  const minimum = mode === "stream" ? 0 : settledPrefix
  if (hiddenAnswer(text, minimum)) return undefined
  const labels = linkLabels(text)
  if (strict && labels.includes("](")) return undefined
  if (labels !== text && hiddenAnswer(labels, minimum)) return undefined
  return labels
}

function hiddenAnswer(text, minimum) {
  if (hasHiddenTag(text) || hasHiddenPrefix(text, minimum)) return true
  const plain = text.replace(/[*_~\x60]/gu, "")
  return plain !== text && (hasHiddenTag(plain) || hasHiddenPrefix(plain, minimum))
}

function answerPreview(text, budget) {
  const room = budget - noticeBytes
  const { read } = utf8.encodeInto(text, new Uint8Array(room))
  const boundary = graphemes.segment(text).containing(read).index
  const prefix = text.slice(0, boundary)
  if (hiddenAnswer(prefix, settledPrefix)) return undefined
  return { text: prefix + clippingNotice, quotes: [], clipped: true }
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

function safeFileName(file) {
  const { name } = file
  return (
    publicSource(file, "user") &&
    Buffer.byteLength(name) <= 255 &&
    !/[\p{Cc}\p{Bidi_Control}]/u.test(name) &&
    !hasHiddenTag(name)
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
  if (item.role !== "user" && item.role !== "assistant") return false
  const { text } = item
  if (typeof text !== "string" || text.length > answerUnits || !text.isWellFormed()) return false
  if (item.markdown !== undefined && item.markdown !== text) return false
  if (item.offset !== undefined && item.offset !== 0) return false
  if (item.totalLength !== undefined && item.totalLength !== text.length) return false
  if (item.role === "assistant" && /(?!\r\n|[\n\t])\p{Cc}/u.test(text)) return false
  if (!answerPhase(item) || !publicSource(item, item.role)) return false
  return completeResource(item)
}

function publicSnapshot(page, index) {
  if (page.session.isBot || page.session.latestBotMessage != null || !publicSource(page))
    return false
  const copies = page.conversation
  if (copies === undefined) return true
  if (!Array.isArray(copies)) return false

  const item = page.items[index]
  if (copies.length !== page.items.length || copies[index]?.id !== item.id) return false
  if (copies.some((row, indexOther) => indexOther !== index && row?.id === item.id)) return false
  return sameSnapshot(item, copies[index])
}

function sameSnapshot(item, copy) {
  if (!readable(copy)) return false
  if (copy.sessionId !== undefined && copy.sessionId !== item.sessionId) return false
  if (copy.messageId !== undefined && copy.messageId !== item.messageId) return false
  if (copy.role !== item.role || copy.isGenerating !== item.isGenerating) return false
  if (copy.phase != null && copy.phase !== item.phase) return false
  return copy.text === item.text
}

function completeSnapshot(value) {
  if (value.isSnapshot !== undefined && value.isSnapshot !== true) return false
  return !value.partial && !value.truncated
}

function publicSource(value, role) {
  if (!publicFields(value, role)) return false
  for (const meta of [value.meta, value._meta, value.metadata]) {
    if (meta != null && !publicFields(meta, role)) return false
  }
  return true
}

function publicFields(value, role) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  if (!completeSnapshot(value) || value.isBot) return false
  if (value.visible !== undefined && value.visible !== true) return false
  if (value.isVisible !== undefined && value.isVisible !== true) return false
  if (value.hidden || value.isHidden || value.private || value.isPrivate) return false
  if (value.visibility != null && value.visibility !== "public") return false
  if (value.channel != null && value.channel !== "final") return false
  if (value.phase != null && !["commentary", "final"].includes(value.phase)) return false
  if (value.role != null && value.role !== role) return false
  if (value.speaker != null && value.speaker !== role) return false
  if (value.sender != null && value.sender !== role) return false
  if (value.audience !== undefined && !userAudience(value.audience)) return false
  if (value.annotations !== undefined && !publicAnnotations(value.annotations)) return false
  return (
    value.origin == null &&
    value.sentByAgentId == null &&
    value.sentByAgentMachineId == null &&
    value.attribution == null &&
    value.compaction == null &&
    value.parentToolCallId == null &&
    value.codevisorSubagent == null &&
    value.detailResource == null &&
    value.botId == null
  )
}

function publicAnnotations(value) {
  if (!userAudience(value?.audience)) return false
  return Object.keys(value).every((key) => ["audience", "priority", "lastModified"].includes(key))
}

function userAudience(audience) {
  return (
    Array.isArray(audience) &&
    audience.includes("user") &&
    audience.every((role) => role === "user" || role === "assistant")
  )
}

function completeResource(item) {
  const resource = item.textResource
  if (resource == null) return true
  if (!publicSource(resource, item.role) || !isTextKey(resource.entryKey, item.messageId))
    return false
  if (typeof item.id !== "string" || !item.id || resource.itemId !== item.id) return false
  if (!Array.isArray(resource.fields) || resource.fields.length !== 1) return false

  const [field] = resource.fields
  return (
    publicSource(field, item.role) &&
    field.name === "text" &&
    field.encoding === "text" &&
    field.sizeBytes === item.text.length * 2 &&
    (item.textRevision == null || field.revision === item.textRevision) &&
    (item.textGeneration == null || field.generation === item.textGeneration)
  )
}

function isTextKey(key, messageId) {
  if (typeof key !== "string" || !/^(?:message::.+|imported-text|text:\d+)$/.test(key)) return false
  if (messageId == null || !key.startsWith("message::")) return true
  return typeof messageId === "string" && key === "message::" + messageId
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
    if (!publicSource(app, "assistant")) continue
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
