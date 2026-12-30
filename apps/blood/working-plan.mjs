import { types } from "node:util"

import { publicSource } from "./conversation-visibility.mjs"
import { hasHiddenTag } from "./quote-tags.mjs"

const maxEntries = 64
const maxEntryBytes = 4096
const maxPlanBytes = 32 * 1024
const maxCurrentBytes = 512
const maxCurrentGraphemes = 120
const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" })
const priorities = new Set(["high", "medium", "low"])
const statuses = new Set(["pending", "in_progress", "completed"])

export function workingPlan(page) {
  if (!publicPlan(page)) return undefined
  const { entries } = page.sessionPlan
  const completed = entries.filter((entry) => entry.status === "completed").length
  if (completed === entries.length) return undefined

  return { completed, total: entries.length, current: currentStep(entries) }
}

export function publicPlan(page) {
  return (
    currentPage(page) &&
    record(page.sessionPlan, ["entries"]) &&
    validEntries(page.sessionPlan.entries)
  )
}

function currentPage(page) {
  if (!unrestricted(page) || !Object.hasOwn(page, "sessionPlan")) return false
  if (Object.hasOwn(page, "hasNewer") && page.hasNewer !== false) return false

  const metadata = [page.meta, page._meta, page.metadata]
  if (metadata.some((value) => value != null && !unrestricted(value))) return false
  return publicSource(page)
}

const restriction =
  /^(?:sessionPlan)?(?:is)?(?:secret|confidential|sensitive|redacted|partial|truncated|clipped|incomplete)$/i

function unrestricted(source) {
  if (!record(source)) return false
  return !Object.keys(source).some((key) => restriction.test(key) && source[key] !== false)
}

function currentStep(entries) {
  const active =
    entries.find((entry) => entry.status === "in_progress") ??
    entries.find((entry) => entry.status === "pending")
  const text = active.content.trim().replace(/\p{Zs}+/gu, " ")
  if (Buffer.byteLength(text) > maxCurrentBytes) return ""
  if ([...graphemes.segment(text)].length > maxCurrentGraphemes) return ""
  return text
}

function validEntries(entries) {
  if (types.isProxy(entries) || !Array.isArray(entries)) return false
  if (entries.length === 0 || entries.length > maxEntries) return false
  if (Object.getPrototypeOf(entries) !== Array.prototype) return false
  if (Reflect.ownKeys(entries).length !== entries.length + 1) return false

  let bytes = 0
  for (let index = 0; index < entries.length; index++) {
    if (!dataField(entries, index)) return false
    const entry = entries[index]
    if (!validEntry(entry)) return false
    bytes += Buffer.byteLength(entry.content)
    if (bytes > maxPlanBytes) return false
  }
  return true
}

function validEntry(entry) {
  if (!record(entry, ["content", "priority", "status"])) return false
  if (!priorities.has(entry.priority) || !statuses.has(entry.status)) return false
  return publicStep(entry.content)
}

function record(value, fields) {
  if (value === null || typeof value !== "object" || types.isProxy(value)) return false
  if (Object.getPrototypeOf(value) !== Object.prototype) return false
  const keys = Reflect.ownKeys(value)
  if (fields && keys.length !== fields.length) return false
  return (fields ?? keys).every((key) => dataField(value, key))
}

function dataField(value, key) {
  const field = Object.getOwnPropertyDescriptor(value, key)
  return field?.enumerable === true && Object.hasOwn(field, "value")
}

export function publicStep(content) {
  if (typeof content !== "string" || content.length > maxEntryBytes) return false
  if (Buffer.byteLength(content) > maxEntryBytes) return false

  const plain = content.replace(/\p{RGI_Emoji}/gv, "")
  if (/[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\uFFFD]/u.test(plain)) return false

  const probe = plain.normalize("NFKD").replace(/\p{M}/gu, "").replace(/ +/g, " ").trim()
  if (!/\p{L}/u.test(probe) || hasHiddenTag(probe)) return false
  return !restricted.some((pattern) => pattern.test(probe))
}

const tag = /<[a-z!?/|]|< +(?:\/|codev|[a-z][\w-]* *>)/i
const encoded = /\\|%[\da-f]{2}|&(?:#|[a-z]+;|(?:amp;)*lt\b)/i
const markup = /[\x60[\]{}]|\*\*|~~|(?:^| )[_*]\S|^(?:[-+*>]|#{1,6}|\d+[.)]) /
const destination = /:\/\/|\b(?:file|mailto|data|javascript|codevisor):\S|\S@[\w.-]+\.\w/i
const absolutePath = /(?:^|[ ("'=])(?:~?\/|[a-z]:\/)\S/i
const truncated = /<$|&l$|(?:^| )\.{3}|\.{3}(?: |$)|\b(?:truncated|omitted|clipped)(?:\)|$)/i
const classification = /\b(?:SECRET|HIDDEN|INTERNAL|PRIVATE|SENSITIVE|TRUNCATED)\b/
const confidential =
  /(?:^|[^a-z])(?:confidential|redacted|do[ _-]not[ _-](?:show|share|display|leak)|(?:internal|agent|assistant|private)[ _-]only)(?:$|[^a-z])/i
const marker = /(?:^|[^a-z])(?:private|hidden|secret|sensitive|internal|truncated) *(?:$|[:=_-])/i
const labeledData = /\b(?:analysis|reasoning|system|metadata|raw[ _-]?(?:input|output))["']? *[:=]/i
const internal =
  /\b(?:codevisor(?:[-_](?:event|quote|context)|subagent|execution|skill)|sessionUpdate|stateRevision|parentToolCallId)\b/i
const fieldId = /(?:\b[Ii][Dd]|[\w-](?:Id|ID)|[-_]id)["']? *[:=]/
const providerId =
  /\b(?:call|toolu|tooluse|msg|resp|thread|turn|session|sess|run|item|chatcmpl|req)[_:][\w-]+/i
const numberedId =
  /\b(?:call|tool|message|thread|turn|session|run|item|agent|task)[_-](?=[\w-]*\d)[\w-]+/i
const uuid = /[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/i
const opaque = /\b(?:[\da-f]{24,}|(?=[a-z\d]*\d)[a-z\d]{24,})\b/i
const credential =
  /(?:pass(?:word|wd|phrase)|secret|token|credential|cookie|authorization|(?:api|private|access|auth|ssh|signing)[ _-]?key)["']? *[:=]/i
const bearer = /\bbearer +(?!(?:tokens?|authentication)(?: |$))\S/i
const basic = /\b[Bb]asic +(?=[\w+/]{12})[\w+/]+[A-Z\d+/=]/
const key =
  /-----BEGIN\b|\b(?:sk[-_]|gh[pousr]_|github_pat_|glpat-|xox[baprs]-|npm_|pypi-|eyJ[\w-]*\.)[\w-]+/i
const accessKey = /\b(?:(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[\w-]{16,})/

const restricted = [
  tag,
  encoded,
  markup,
  destination,
  absolutePath,
  truncated,
  classification,
  confidential,
  marker,
  labeledData,
  internal,
  fieldId,
  providerId,
  numberedId,
  uuid,
  opaque,
  credential,
  bearer,
  basic,
  key,
  accessKey
]
