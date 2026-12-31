import { detailKey } from "./activity.mjs"
import { answerAttachmentText } from "./answer-attachment-links.mjs"
import { assistantMedia } from "./assistant-media.mjs"
import { sessionOptions } from "./conversation-model.mjs"
import {
  completedCompaction,
  completeResource,
  forkMarker,
  publicSource,
  userFork
} from "./conversation-visibility.mjs"
import { completedPlan } from "./delivery-turn.mjs"
import { ambiguousLinks, answerLabels, linkLabels } from "./markdown-links.mjs"
import { maxPromptBytes } from "./prompt-input.mjs"
import { confirmedAnswer, safeDraft, unrestricted } from "./provisional-answer.mjs"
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
const oversizeBody = Symbol("oversizeBody")
const clippingNotice = "\n\n… (response truncated)"
const noticeBytes = Buffer.byteLength(clippingNotice)
const settledPrefix = 5
const utf8 = new TextEncoder()
const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" })
const sessionFields = ["id", "serverId", "projectId", "workspaceId", "createdAt"]
const archiveFields = ["archivedAt", "agentSessionId", "harnessId", "harnessAccountId", "origin"]

export function conversation(expected, page, options = {}) {
  const { streaming, provisional, positions } = options
  const session = verifiedSession(expected, page)
  if (session.archivedAt || session.isArchived) throw new Error("Chat identity changed")

  const answer = streamingAnswer(expected, page, streaming, provisional)
  const { rows, truncated, start } = settledRows(page, "live", { ...options, answer })
  bindQuotes(rows)
  const lines = rows.map(({ line }) => line)
  if (answer) lines.push(answer.line)
  const reply = { route: session.id, ok: true, lines, ...sessionOptions(page) }
  if (truncated) reply.truncated = true
  if (positions) {
    if (answer) answer.line.position = page.items.at(-1).sequence
    reply.history_first = page.items[start].sequence
    reply.before = start > 0 || page.hasMore ? String(reply.history_first) : ""
  }
  return reply
}

export function archivedConversation(expected, page, bodies) {
  verifiedArchive(expected, page)
  return settledRows(page, "archive", { bodies }).rows.map(({ line }) => line)
}

export function oversizeNotice(text) {
  return publicAnswer(text, "live", true)?.trim() ? oversizeBody : undefined
}

export function verifiedSession(expected, page) {
  const session = page?.session
  if (!session || sessionFields.some((key) => session[key] !== expected[key]))
    throw new Error("Chat identity changed")
  if (!Array.isArray(page.items) || page.items.some((item) => item?.sessionId !== session.id))
    throw new Error("Chat identity changed")
  return session
}

export function verifiedArchive(expected, page) {
  const session = verifiedSession(expected, page)
  if (!sameArchive(expected, session)) throw new Error("Archived chat identity changed")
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

function streamingAnswer(expected, page, enabled, provisional) {
  if (enabled !== true || (page.hasNewer != null && page.hasNewer !== false)) return undefined
  const item = page.items.at(-1)
  if (!generatingAssistant(item) || !publicStream(page, item)) return undefined
  const asserted = item.phase === "final"
  if (!asserted && !confirmedAnswer(provisional, expected, page)) return undefined
  const message = item.id.toLowerCase()
  if (
    page.items.some(
      (row, i) =>
        i < page.items.length - 1 && isMessageUuid(row.id) && sourceKey(row.id) === message
    )
  )
    return undefined

  const text = displayedMessage(page, page.items.length - 1, "stream", textBudget)?.text
  if (!text?.trim() || (!asserted && !safeDraft(text))) return undefined

  const line = { user: false, text, seconds: -1, message, streaming: true }
  return { line, bytes: Math.max(Buffer.byteLength(item.text), Buffer.byteLength(text)) }
}

function publicStream(page, item) {
  const { origin: _origin, ...session } = page.session
  if (!publicSource(session) || ![page, session, item].every(unrestricted)) return false
  const copy = Array.isArray(page.conversation) && page.conversation.at(-1)
  if (copy && !unrestricted(copy)) return false
  for (const resource of [item.textResource, copy?.textResource]) {
    if (resource == null) continue
    if (!unrestricted(resource) || !unrestricted(resource.fields?.[0])) return false
  }
  return true
}

function generatingAssistant(item) {
  return item?.role === "assistant" && item.isGenerating === true && isMessageUuid(item.id)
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

function settledRows(page, mode, options) {
  const { answer, reserved = 0, positions = false, bodies, parentPrompt } = options
  const rows = []
  let truncated = false
  let budget = textBudget - (answer?.bytes ?? 0)
  let available = readerLimit - envelopeReserve - reserved - wireSize(page.session.id)
  let links = 0
  if (answer) available -= wireSize(answer.line)

  const first = Math.max(0, page.items.length - messageLimit)
  let start = first
  for (let index = page.items.length - 1; index >= first; index--) {
    const item = page.items[index]
    if (item.isGenerating !== false) continue
    const body = bodies?.get(item)
    if (body === null) {
      if (positions) start = index + 1
      else truncated = true
      break
    }
    const row = parentPrompt?.(index) ?? settledRow(page, index, mode, budget, positions, body)
    if (!row) continue

    if (positions) row.line.position = item.sequence
    budget -= Buffer.byteLength(row.line.text)
    available -= wireSize(row.line)
    if (!row.line.user && row.line.text.includes("](")) links = fileLinkReserve
    if (budget < 0 || available < links || (positions && row.clipped && (rows.length || answer))) {
      if (positions) start = index + 1
      else truncated = true
      break
    }
    rows.push(row)
    if (row.clipped) truncated = true
  }
  return { rows: rows.toReversed(), truncated, start }
}

function wireSize(value) {
  return Buffer.byteLength(JSON.stringify(value)) + 1
}

function settledRow(page, index, mode, budget, positions, body) {
  const item = page.items[index]
  if (
    item.origin === "fork" &&
    userFork(page.session) &&
    forkMarker(item) &&
    publicSnapshot(page, index)
  ) {
    const line = { user: false, notice: true, forked: true, text: "Chat forked" }
    return { item, line, quotes: [] }
  }
  if (completedCompaction(item) && publicSnapshot(page, index)) {
    const line = { user: false, notice: true, compacted: true, text: "Context compacted" }
    return { item, line, quotes: [] }
  }
  if (body === oversizeBody) {
    const line = { user: false, notice: true, text: "Response too large to display." }
    return { item, line, quotes: [] }
  }

  const prompt = displayedMessage(page, index, mode, budget, positions, body)
  if (!prompt) return undefined
  if (
    mode === "live" &&
    page.session.harnessId === "codex" &&
    item.planDocument &&
    (index !== page.items.length - 1 || page.pendingPlanApproval === false) &&
    completedPlan(item, page.eventCursor) &&
    !prompt.clipped
  ) {
    const { origin, ...metadata } = page.session
    const plan = origin === "codevisor" && publicSource(metadata) && progressText(item.planDocument)
    if (plan && plan !== prompt.text) {
      const combined = [prompt.text, "### Proposed plan", plan].filter(Boolean).join("\n\n")
      if (Buffer.byteLength(combined) <= budget) prompt.text = combined
    }
  }
  const files = prompt.media ? displayFiles(prompt.media) : userFiles(item)
  const apps = pluginLabels(item)
  if (!prompt.text.trim() && !files.length && !apps.length) return undefined

  const text = apps.length && !prompt.text.trim() ? "" : prompt.text
  const line = { user: item.role === "user", text, seconds: elapsed(item) }
  if (prompt.quotes.length) line.quotes = prompt.quotes.map(({ mark }) => mark)
  if (apps.length) line.apps = apps.map(({ title, tool }) => ({ title, tool }))
  if (mode === "live") addLiveFields(line, item, files)
  else if (files.length) line.files = files.map(({ name }) => ({ id: "", name, image: false }))
  return { item, line, quotes: prompt.quotes, clipped: prompt.clipped }
}

function addLiveFields(line, item, files) {
  if (files.length) line.files = files
  if (!line.user && files.length) line.assistant_files = true
  if (isMessageUuid(item.id)) line.message = item.id.toLowerCase()
  if (line.user && isMessageUuid(item.messageId)) line.outgoing = item.messageId.toLowerCase()
  const detail = detailKey(item)
  if (detail) line.detail = detail
}

function displayedMessage(page, index, mode, budget = messageBytes, positions = false, body) {
  const item = page.items[index]
  if (body === undefined ? !readable(item) : !completeAnswer(item, body)) return undefined
  const text = body ?? item.text
  const bytes = Buffer.byteLength(text)
  if (item.isGenerating && bytes > messageBytes && !completeStream(page, item, bytes))
    return undefined
  if (!publicSnapshot(page, index)) return undefined
  if (item.role === "user")
    return userPrompt(item.text, mode === "archive", positions && mode === "live")

  const media =
    mode === "live" && item.attachments?.length && isMessageUuid(item.id)
      ? assistantMedia(item, page)
      : undefined
  const prompt = displayedAnswer(text, bytes, mode, budget, media)
  if (prompt && media?.length) prompt.media = media
  return prompt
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

function displayedAnswer(raw, bytes, mode, budget, media) {
  const extended = bytes > messageBytes
  const strict = mode !== "live" || extended
  const original = publicAnswer(raw, mode, strict)
  if (original === undefined) return undefined
  const rendered = answerAttachmentText(raw, media)
  const labels = rendered === raw ? original : publicAnswer(rendered, mode, strict)
  if (labels === undefined) return undefined

  const inert = mode !== "live" || bytes > inlineBytes || (extended && bytes > budget)
  const text = inert ? labels : rendered
  const canClip = extended && budget > noticeBytes && text.trim() !== ""
  if (canClip && Buffer.byteLength(text) > budget) return answerPreview(text, budget)
  return { text, quotes: [] }
}

export function queueText(row) {
  const { origin, ...source } = row
  if (origin !== undefined && origin !== "user") return undefined
  if (!publicSource(source, "user") || !readable({ ...source, role: "user" })) return undefined
  if (/[\p{Bidi_Control}]/u.test(row.text) || /(?!\r\n|[\n\t])\p{Cc}/u.test(row.text))
    return undefined
  const item = userPrompt(row.text, true)
  if (!item || hiddenAnswer(item.text, settledPrefix)) return undefined
  return item.text
}

function userPrompt(text, inert, history = false) {
  if (inert && ambiguousLinks(text, true)) return undefined
  const prompt = quotedPrompt(text, inert ? linkLabels : (value) => value, { history })
  if (!prompt || hiddenAnswer(prompt.text, settledPrefix)) return undefined
  if (inert && prompt.text.includes("](")) return undefined
  return prompt
}

export function progressText(text) {
  if (!text.isWellFormed() || /(?!\r\n|[\n\t])\p{Cc}/u.test(text)) return undefined
  return publicAnswer(text, "stream", true)
}

function publicAnswer(text, mode, strict) {
  if (strict && /\p{Bidi_Control}/u.test(text)) return undefined
  const minimum = mode === "stream" ? 0 : settledPrefix
  if (hiddenAnswer(text, minimum)) return undefined
  const labels = answerLabels(text, strict, mode === "stream")
  if (labels === undefined) return undefined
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
  return displayFiles(item.attachments)
}

function displayFiles(files) {
  return files.map(({ fileId: id, name, kind }) => ({
    id,
    name,
    image: kind === "image"
  }))
}

export function safeFileName(file) {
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
  return readablePreview(item) && completeResource(item)
}

export function readablePreview(item) {
  if (item.role !== "user" && item.role !== "assistant") return false
  const { text } = item
  if (typeof text !== "string" || text.length > answerUnits || !text.isWellFormed()) return false
  if (item.role === "user" && Buffer.byteLength(text) > maxPromptBytes) return false
  if (item.markdown !== undefined && item.markdown !== text) return false
  if (item.offset !== undefined && item.offset !== 0) return false
  if (item.totalLength !== undefined && item.totalLength !== text.length) return false
  if (item.role === "assistant" && /(?!\r\n|[\n\t])\p{Cc}/u.test(text)) return false
  return answerPhase(item) && publicSource(item, item.role)
}

function completeAnswer(item, text) {
  return (
    item.role === "assistant" &&
    item.isGenerating === false &&
    item.textResource != null &&
    readablePreview(item) &&
    typeof text === "string" &&
    text.startsWith(item.text) &&
    text.isWellFormed() &&
    !/(?!\r\n|[\n\t])\p{Cc}/u.test(text) &&
    completeResource({ ...item, text })
  )
}

export function publicSnapshot(page, index) {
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

function bindQuotes(rows) {
  const visible = new Map()
  for (const { line } of rows) indexSource(visible, line.message, line)

  const bind = createQuoteBinder()
  const earlier = { user: new Map(), assistant: new Map() }
  for (const { item, line, quotes } of rows) {
    for (const quote of quotes) {
      const target = earlier[quote.role].get(sourceKey(quote.message))
      if (target?.notice) {
        delete quote.mark.target
        delete quote.mark.role
        continue
      }
      if (!target?.message) continue
      if (visible.get(target.message) === target) bind(quote, target)
    }
    indexSource(earlier[item.role], item.id, line)
    if (item.role === "user") indexSource(earlier.user, item.messageId, line)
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

export function pluginLabels(item) {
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
