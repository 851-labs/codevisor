import { isDeepStrictEqual } from "node:util"

import { detailKey } from "./activity.mjs"
import { answerAttachmentText } from "./answer-attachment-links.mjs"
import { eventRow, otherParty, promptAfterHandoff } from "./bot-log-events.mjs"
import { publicSource, textField } from "./conversation-visibility.mjs"
import { progressText } from "./conversation.mjs"
import { safeDraft, unrestricted } from "./provisional-answer.mjs"
import { hasHiddenTag, quotedPrompt } from "./quote-tags.mjs"
import { validId } from "./records.mjs"
import { validName } from "./upload-rules.mjs"

const rowBytes = 32 * 1024
const sourceLimit = 64 * 1024
const pageLimit = 16
const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" })

export function botLogRows(owner, page) {
  if (!publicPage(owner, page)) return []

  const rows = []
  for (const [index, item] of page.items.entries()) {
    if (!publicItem(owner, item)) continue
    if (page.conversation && !sameMessage(item, page.conversation[index])) continue
    const content = project(owner, item)
    if (content) rows.push({ item: item.id, position: item.sequence, ...content })
  }
  return rows.toSorted((a, b) => a.position - b.position)
}

function publicPage(owner, page) {
  if (![owner?.session, owner?.id].every(validId) || !safeDraft(owner.session)) return false
  if (!visible(page) || !Array.isArray(page.items) || page.items.length > pageLimit) return false
  if (page.session !== undefined && !publicSession(owner, page.session)) return false
  if (!distinctItems(page.items)) return false
  const copies = page.conversation
  if (copies === undefined) return true
  return Array.isArray(copies) && copies.length === page.items.length && distinctItems(copies)
}

function publicSession(owner, session) {
  if (!record(session) || session.id !== owner.session) return false
  const { origin, botId, isBot, ...fields } = session
  if (origin != null && origin !== "codevisor") return false
  if (botId != null && botId !== owner.id) return false
  if (isBot !== undefined && typeof isBot !== "boolean") return false
  return visible(fields)
}

function distinctItems(items) {
  const ids = items.map((item) => (validId(item?.id) ? item.id.toLowerCase() : undefined))
  return new Set(ids).size === items.length
}

const shared = ["id", "role", "messageId", "text", "createdAt", "isGenerating", "attachments"]

function sameMessage(item, copy) {
  if (!record(copy) || !shared.every((key) => isDeepStrictEqual(copy[key], item[key]))) return false
  return Object.keys(copy).every(
    (key) => Object.hasOwn(item, key) && isDeepStrictEqual(copy[key], item[key])
  )
}

const publicity = new Set([
  "visible",
  "isVisible",
  "visibility",
  "channel",
  "audience",
  "annotations",
  "isSnapshot",
  "hidden",
  "private",
  "isHidden",
  "isPrivate",
  "role",
  "sender",
  "speaker",
  "phase"
])
const itemFields = new Set([
  ...shared,
  ...publicity,
  "sessionId",
  "sequence",
  "revision",
  "updatedAt",
  "hasDetails",
  "turnId",
  "startedAt",
  "endedAt",
  "stopReason",
  "stopDetail",
  "stopKind",
  "retryable",
  "planDocument",
  "planResource",
  "planProposedAt",
  "planResumedAt",
  "textResource",
  "textGeneration",
  "textRevision",
  "textPosition",
  "setupRequests",
  "interactions",
  "iosBuilds",
  "pluginSetups",
  "apps",
  "meta",
  "_meta",
  "metadata",
  "origin",
  "attribution",
  "sentByAgentId",
  "sentByAgentMachineId",
  "markdown",
  "offset",
  "totalLength"
])

function record(value) {
  return (
    value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype
  )
}

function visible(value, role, phase) {
  if (!record(value) || !publicSource(value, role) || !unrestricted(value)) return false
  for (const meta of [value, value.meta, value.metadata, value._meta]) {
    if (meta == null) continue
    if (meta !== value && !Object.keys(meta).every((key) => publicity.has(key))) return false
    if (meta.phase != null && meta.phase !== phase) return false
    if (meta.channel != null && phase === "commentary") return false
  }
  return true
}

function publicItem(owner, item) {
  if (!record(item) || !Object.keys(item).every((key) => itemFields.has(key))) return false
  if (item.sessionId !== owner.session || !validId(item.id) || !safeDraft(item.id)) return false
  if (!counter(item.sequence) || typeof item.isGenerating !== "boolean") return false
  if (item.hasDetails !== undefined && typeof item.hasDetails !== "boolean") return false
  if (!validMessage(item) || !publicResource(item)) return false
  const { origin, attribution, sentByAgentId, sentByAgentMachineId, ...fields } = item
  if (!visible(fields, item.role, item.phase)) return false

  const agentSender = sentByAgentId !== undefined || sentByAgentMachineId !== undefined
  if (item.role === "assistant")
    return origin === undefined && !agentSender && attribution === undefined
  if (item.role !== "user" || item.phase != null || item.isGenerating) return false
  if (attribution !== undefined)
    return origin === undefined && !agentSender && appPrompt(attribution, item.id)
  if (origin !== undefined) return origin === "event" && !agentSender
  if (!agentSender) return true
  return validId(sentByAgentMachineId) && otherParty(sentByAgentId, owner.session)
}

function appPrompt(source, itemId) {
  if (!record(source) || source.kind !== "app" || !validId(source.viewId)) return false
  if (source.viewId.toLowerCase() === itemId.toLowerCase()) return false
  if (!Object.keys(source).every((key) => ["kind", "viewId", "plugin"].includes(key))) return false
  const { plugin } = source
  if (typeof plugin !== "string" || !plugin.trim() || /\p{Cc}/u.test(plugin)) return false
  return safeText(plugin)
}

function counter(value) {
  return Number.isSafeInteger(value) && value >= 0
}

const privateIdentity =
  /(?:^|[.:_-])(?:agent-report|thoughts?|thinking|analysis|reasoning|system|internal|private)(?:[.:_-]|$)/i

function validMessage({ messageId, text, markdown, offset, totalLength }) {
  if (typeof text !== "string" || text.length > sourceLimit || !text.isWellFormed()) return false
  if (markdown !== undefined && markdown !== text) return false
  if (offset !== undefined && offset !== 0) return false
  if (totalLength !== undefined && totalLength !== text.length) return false
  if (messageId === undefined) return true
  return (
    typeof messageId === "string" &&
    /^[\w.:-]{1,512}$/.test(messageId) &&
    !privateIdentity.test(messageId)
  )
}

const resourceFields = new Set(["itemId", "entryKey", "fields"])
const bodyFields = new Set(["name", "revision", "encoding", "sizeBytes", "generation", "pageCount"])

function publicResource(item) {
  const counters = [item.textRevision, item.textPosition, item.textGeneration]
  if (!counters.every((value) => value === undefined || counter(value))) return false
  const resource = item.textResource
  if (resource === undefined) return true
  const field = textField(item)
  if (!field || !counter(field.revision) || field.sizeBytes !== item.text.length * 2) return false
  if (!Object.keys(resource).every((key) => resourceFields.has(key))) return false
  if (!Object.keys(field).every((key) => bodyFields.has(key))) return false
  if (field.generation !== undefined && !counter(field.generation)) return false
  if (field.pageCount !== undefined && !completePages(field.pageCount, item.text.length))
    return false
  if (resource.entryKey.startsWith("message::")) return item.messageId !== undefined
  return item.messageId === undefined || resource.entryKey === item.messageId
}

const blockSize = 8192

function completePages(count, length) {
  return (
    counter(count) &&
    count >= Math.ceil(length / blockSize) &&
    count <= Math.ceil(length / (blockSize - 1))
  )
}

function project(owner, item) {
  if (item.origin === "event") {
    if (item.attachments !== undefined && attachmentIds(item.attachments)?.size !== 0)
      return undefined
    return eventRow(owner, item.text, visible)
  }
  const text = displayText(item)
  if (text === undefined) return undefined
  if (item.role === "assistant") return assistantRow(item, text)
  if (!text.trim()) return undefined
  if (item.sentByAgentId) return { kind: "agent", caption: "Agent message", text }
  return { kind: "user", text }
}

function assistantRow(item, text) {
  const commentary = item.phase === "commentary"
  if (commentary && (!item.messageId || item.isGenerating)) return undefined
  if (item.isGenerating && (item.endedAt || item.stopReason || item.stopKind)) return undefined
  if (item.isGenerating && text.trim() && item.phase !== "final") return undefined

  const detail = detailKey(item)
  if (!text.trim() && !detail && !item.isGenerating) return undefined
  const row = { kind: commentary ? "commentary" : "answer", text }
  if (detail) row.detail = detail
  if (item.isGenerating) row.generating = true
  return row
}

function displayText(item) {
  const { attachments: files = [] } = item
  const ids = attachmentIds(files)
  if (!ids) return undefined
  if (item.attribution) ids.add(item.attribution.viewId.toLowerCase())

  let text = item.text.replaceAll("\r\n", "\n")
  if (item.role === "user" && hasHiddenTag(text)) {
    if (!item.sentByAgentId) text = promptAfterHandoff(text)
    if (text === undefined) return undefined
    const prompt = quotedPrompt(text, (part) => part)
    if (!prompt || !prompt.quotes.every((quote) => safeText(quote.exact))) return undefined
    text = prompt.text
  }
  text = answerAttachmentText(text, files)
  if (!safeText(text)) return undefined
  return labeledPreview(text, files, ids)
}

function labeledPreview(text, files, ids) {
  const hideIds = (value) =>
    value.replace(/[\w-]+/g, (word) => (ids.has(word.toLowerCase()) ? "…" : word))
  if (ids.size) text = hideIds(text)
  const labels = files.map((file) => "Attachment: " + hideIds(file.name))
  const suffix = labels.length ? "\n\n" + labels.join("\n") : ""
  if (!text.trim()) return suffix.trimStart()
  return preview(text, rowBytes - Buffer.byteLength(suffix)) + suffix
}

function attachmentIds(files) {
  if (!Array.isArray(files) || files.length > 10) return undefined
  const ids = new Set()
  for (const file of files) {
    if (!safeFile(file)) return undefined
    ids.add(file.fileId.toLowerCase())
  }
  if (ids.size !== files.length) return undefined
  return ids
}

const fileFields = new Set(["fileId", "name", "mimeType", "sizeBytes", "kind"])

function safeFile(file) {
  if (!record(file) || !Object.keys(file).every((key) => fileFields.has(key))) return false
  if (!validId(file.fileId) || !["image", "file"].includes(file.kind)) return false
  if (!counter(file.sizeBytes) || typeof file.mimeType !== "string") return false
  if (!/^[\w.+-]{1,127}\/[\w.+-]{1,127}$/.test(file.mimeType)) return false
  const name = file.name
  return (
    validName(name) &&
    name.trim() === name &&
    Buffer.byteLength(name) <= 255 &&
    !/[<>[\]\p{Zl}\p{Zp}]/u.test(name) &&
    safeText(name)
  )
}

function preview(text, limit) {
  if (Buffer.byteLength(text) <= limit) return text
  const { read } = new TextEncoder().encodeInto(
    text,
    new Uint8Array(limit - Buffer.byteLength("…"))
  )
  const end = graphemes.segment(text).containing(read).index
  return text.slice(0, end) + "…"
}

const hidden =
  /<\s*\/?\s*(?:think(?:ing)?|thoughts?|analysis|reasoning|system|developer|internal|private|hidden|tool[_-]?(?:call|result)|assistant|instructions)\b/i
const classified =
  /\b(?:system[ -]?(?:prompt|instructions?)|chain[- ]of[- ]thought|do not (?:share|show|display|leak)|(?:agent|assistant|internal|private)[ -]only)\b/i
const payload =
  /\b(?:sessionUpdate|agentthoughtchunk|raw(?:input|output|payload)|provider(?:payload|data)|thoughts?|thinking|analysis|reasoning|system|metadata|toolcalls?|toolresults?|role|messages|choices|contentblocks?)["']?\s*[:=]/i
const unsafeUrl =
  /(?:\b(?:file|data|javascript|codevisor):|attachments\.codevisor\.invalid|\/\/[^\s/]+@|[?&#](?:[^\s=?#&]*?(?:key|token|auth|signature|credential|password)|sig|code|jwt|session|secret)=|\/(?:token|auth|secret)\/)/i

const instructions =
  /(?:you are a long-lived Codevisor bot|the user chats with you like iMessage|<\|(?:imstart|system|developer|channel)\|>|\bagentthoughtchunk\b|["'](?:content|payload|raw|response|provider|tooluse|thinking|reasoning|output|input)["']\s*:)/i

const disclosure =
  /(?:raw[ -]?(?:provider[ -]?)?payload|\[(?:analysis|reasoning|thinking|system|private)\]|\b(?:access[ -]?token|password|api[ -]?key|secret|credential)\s+is\s+\S|["']type["']\s*:\s*["'](?:thinking|reasoning|tooluse|toolresult|message|response))/i

export function safeText(text) {
  if (!safeDraft(text)) return false
  const labels = progressText(text)
  if (labels === undefined || !safeDraft(labels)) return false
  return safeContent(text) && (labels === text || safeContent(labels))
}

function safeContent(text) {
  const probe = text
    .normalize("NFKC")
    .replace(/[*_`~\\\p{Default_Ignorable_Code_Point}]/gu, "")
    .replace(/%(?:25)*([\da-f]{2})/gi, (_, code) => String.fromCharCode(Number.parseInt(code, 16)))
    .replace(/&(?:amp;)*(?:lt|#0*60|#x0*3c);/gi, "<")
    .replace(/&(?:amp;)*(?:equals|#0*61|#x0*3d);/gi, "=")
  return (
    safeDraft(probe) &&
    !hasHiddenTag(probe) &&
    !hidden.test(probe) &&
    !classified.test(probe) &&
    !instructions.test(probe) &&
    !disclosure.test(probe) &&
    !payload.test(probe) &&
    !unsafeUrl.test(probe)
  )
}
