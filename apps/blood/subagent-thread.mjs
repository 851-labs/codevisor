import { publicSource } from "./conversation-visibility.mjs"
import { progressText } from "./conversation.mjs"
import { safeDraft, unrestricted } from "./provisional-answer.mjs"
import { identifier } from "./question-fields.mjs"
import { hasHiddenTag } from "./quote-tags.mjs"
import { validId } from "./records.mjs"
import { publicStep } from "./working-plan.mjs"

const statuses = new Set(["pending", "in_progress", "completed", "failed", "cancelled"])
const tools = new Set([
  "read",
  "edit",
  "delete",
  "move",
  "search",
  "execute",
  "fetch",
  "switch_mode",
  "web_search",
  "image_generation",
  "agent",
  "question",
  "other"
])

export function subagentThread(turns, itemId, toolCallId) {
  if (!Array.isArray(turns) || !validId(itemId) || !callId(toolCallId)) return undefined
  const matches = turns.filter((turn) => turn?.item?.id === itemId)
  if (matches.length !== 1 || !validId(matches[0].item.sessionId)) return undefined

  const target = findThread(turns, matches[0].item, toolCallId)
  if (!target) return undefined
  return {
    title: agentTitle(target.spawn.payload),
    status: target.status,
    rows: conversation(target)
  }
}

function findThread(turns, selected, toolCallId) {
  const root = { tasks: new Map(), previous: new Map() }
  const seen = new Set()
  let target
  for (const turn of turns) {
    if (turn?.item?.sessionId !== selected.sessionId) continue
    if (seen.has(turn.item.id)) return undefined
    seen.add(turn.item.id)
    if (!Array.isArray(turn.entries)) continue
    const calls = indexCalls(turn.entries)
    const runs = collect(turn, root, calls)
    rememberRuns(root.previous, calls, runs)
    if (turn.item.id === selected.id) target = runs.get(toolCallId)
  }
  return target
}

function rememberRuns(previous, calls, runs) {
  for (const [id, entry] of calls) {
    if (previous.has(id) || !runs.has(id)) previous.set(id, null)
    else previous.set(id, { thread: runs.get(id), position: entry.position })
  }
}

function publicTurn(turn) {
  const { item } = turn
  return (
    visible(turn) &&
    validId(item.id) &&
    safeDraft(item.id) &&
    item.role === "assistant" &&
    (item.hasDetails === undefined || item.hasDetails === true) &&
    visible(item)
  )
}

function collect(turn, root, calls) {
  const runs = new Map()
  if (!publicTurn(turn)) return runs
  const { item, entries } = turn
  for (const entry of entries) {
    if (!owned(entry, item)) continue
    const { payload, position } = entry
    const owner = ownerOf(entry, root, calls, runs)
    if (!owner) continue

    const piece = { item: item.id, payload, position }
    if (payload.sessionUpdate === "agent_message_patch") {
      if (owner !== root && completeMessage(entry))
        owner.pieces.push({ ...piece, kind: "commentary" })
      continue
    }
    if (calls.get(payload.toolCallId) !== entry || !snapshot(entry, item.id)) continue
    const task = payload._meta?.codevisorSubagent
    if (payload.kind === "agent") {
      const thread = register(owner.tasks, task, piece)
      runs.set(payload.toolCallId, thread)
    } else if (task) followUp(owner.tasks.get(task.taskId), piece)
    if (owner !== root) owner.pieces.push({ ...piece, kind: "tool" })
  }
  return runs
}

function followUp(thread, { item, position, payload }) {
  if (!thread || position <= thread.spawn.position || thread.runIds.has(payload.toolCallId)) return
  const text = display(payload.rawInput?.message)
  if (text) thread.pieces.push({ kind: "prompt", item, position, text })
}

function ownerOf({ payload, position }, root, calls, runs) {
  const parent = payload.parentToolCallId
  if (parent == null) return root
  if (calls.has(parent)) return runs.get(parent)
  const prior = root.previous.get(parent)
  if (prior && prior.position < position) return prior.thread
  return undefined
}

function indexCalls(entries) {
  const calls = new Map()
  for (const entry of entries) {
    const id = entry?.payload?.toolCallId
    if (typeof id === "string") calls.set(id, calls.has(id) ? null : entry)
    if (typeof entry?.key !== "string" || !entry.key.startsWith("tool:")) continue
    const stored = entry.key.slice(5)
    if (stored !== id) calls.set(stored, null)
  }
  return calls
}

function register(tasks, task, piece) {
  let thread = tasks.get(task?.taskId)
  if (!thread) {
    thread = { spawn: piece, tasks: new Map(), runIds: new Set(), pieces: [] }
    if (task) tasks.set(task.taskId, thread)
  }
  const { toolCallId, status } = piece.payload
  thread.status = status
  if (thread.runIds.has(toolCallId)) return thread
  thread.runIds.add(toolCallId)
  if (piece !== thread.spawn || task?.continues) {
    const text = display(piece.payload.rawInput.message)
    thread.pieces.push({ kind: "prompt", item: piece.item, position: piece.position, text })
  }
  return thread
}

function conversation({ spawn, pieces, status }) {
  const rows = []
  const prompt = display(spawn.payload.rawInput.prompt)
  if (prompt) rows.push({ kind: "prompt", item: spawn.item, text: prompt })
  for (const piece of pieces.toSorted((a, b) => a.position - b.position)) {
    const { kind, item, payload } = piece
    if (kind === "prompt") {
      finish(rows)
      if (piece.text) rows.push({ kind, item, text: piece.text })
    } else if (kind === "commentary") {
      const text = display(payload.text)
      if (text) rows.push({ kind, item, text })
    } else {
      const row = toolRow(item, payload)
      if (row) rows.push(row)
    }
  }
  if (status !== "pending" && status !== "in_progress") finish(rows)
  return rows
}

function finish(rows) {
  const last = rows.at(-1)
  if (last?.kind === "commentary") last.kind = "answer"
}

function toolRow(item, payload) {
  const { toolCallId: tool, status } = payload
  if (payload.kind === "agent")
    return { kind: "agent", text: agentTitle(payload), status, item, tool }
  const text = title(payload.title)
  if (text) return { kind: "tool", text, status, item, tool }
  return undefined
}

function agentTitle(payload) {
  return (
    title(payload.title)
      ?.replace(/^Agent: /, "")
      .trim() || "Agent"
  )
}

function title(value) {
  if (!publicStep(value)) return undefined
  return display(value)
}

function owned(entry, item) {
  if (!visible(entry) || !record(entry.payload)) return false
  const { position, revision, payload } = entry
  if (!counter(position) || !counter(revision) || revision < position) return false
  if (payload.statePosition !== position || payload.stateRevision !== revision) return false
  if (payload.parentToolCallId != null && !callId(payload.parentToolCallId)) return false
  return belongs(entry, item) && belongs(payload, item) && payload.textResource == null
}

function belongs(value, item) {
  return (
    (value.sessionId == null || value.sessionId === item.sessionId) &&
    (value.chatItemId == null || value.chatItemId === item.id) &&
    (value.itemId == null || value.itemId === item.id)
  )
}

function snapshot({ key, revision, payload }, itemId) {
  const { parentToolCallId: _parent, detailResource, _meta, ...fields } = payload
  if (fields.sessionUpdate !== "tool_call" || fields.isSnapshot !== true) return false
  if (!callId(fields.toolCallId) || key !== "tool:" + fields.toolCallId) return false
  if (!statuses.has(fields.status) || !tools.has(fields.kind)) return false
  if (fields.offset != null || fields.totalLength != null) return false
  if (fields.kind === "agent" && !record(fields.rawInput)) return false
  if (fields.rawInput != null && !visible(fields.rawInput)) return false
  if (detailResource != null && !toolResource(detailResource, itemId, key, revision, fields))
    return false
  if (_meta == null) return visible(fields)
  if (!record(_meta)) return false
  const { codevisorSubagent, ...meta } = _meta
  if (!visible({ ...fields, _meta: meta })) return false
  return codevisorSubagent === undefined || validTask(codevisorSubagent, fields.kind)
}

function validTask(task, kind) {
  if (!visible(task) || !identifier(task.taskId)) return false
  if (kind !== "agent" && kind !== "other") return false
  if (task.continues === undefined) return true
  return kind === "agent" && typeof task.continues === "boolean"
}

function resourceFor(resource, itemId, key) {
  return (
    visible(resource) &&
    resource.itemId === itemId &&
    resource.entryKey === key &&
    Array.isArray(resource.fields) &&
    resource.fields.length > 0
  )
}

const outputFields = new Set(["rawOutput", "content", "locations", "diffStats", "toolImages"])

function toolResource(resource, itemId, key, revision, fields) {
  if (!resourceFor(resource, itemId, key)) return false
  const names = new Set()
  for (const field of resource.fields) {
    if (!visible(field) || names.has(field.name)) return false
    if (!outputFields.has(field.name) && !inputHeader(field, fields)) return false
    if (!counter(field.revision) || field.revision > revision || !counter(field.sizeBytes))
      return false
    if (field.encoding !== "json" && field.encoding !== "text") return false
    if (field.pageCount !== undefined && (!counter(field.pageCount) || field.pageCount === 0))
      return false
    names.add(field.name)
  }
  return true
}

function inputHeader(field, { kind, rawInput }) {
  return (
    kind === "agent" &&
    Object.keys(rawInput).length === 0 &&
    field.name === "rawInput" &&
    field.encoding === "json" &&
    field.generation === undefined
  )
}

function completeMessage({ key, position, revision, payload }) {
  const { parentToolCallId, detailResource, ...note } = payload
  if (!visible(note) || note.toolCallId != null || !validId(note.chatItemId)) return false
  if (!identifier(note.messageId) || !counter(note.generation)) return false
  const named = key === "message:" + parentToolCallId + ":" + note.messageId
  if (!named && !(key === "text:" + position && key === note.messageId)) return false
  if (note.offset !== 0 || typeof note.text !== "string" || note.totalLength !== note.text.length)
    return false
  if (!resourceFor(detailResource, note.chatItemId, key) || detailResource.fields.length !== 1)
    return false
  const [field] = detailResource.fields
  return (
    visible(field) &&
    field.name === "text" &&
    field.encoding === "text" &&
    field.revision === revision &&
    field.generation === note.generation &&
    field.sizeBytes === note.text.length * 2 &&
    completePages(field.pageCount, note.text.length)
  )
}

const blockSize = 8192

function completePages(count, length) {
  if (count === undefined) return true
  return (
    counter(count) &&
    count >= Math.ceil(length / blockSize) &&
    count <= Math.ceil(length / (blockSize - 1))
  )
}

function counter(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function record(value) {
  return (
    value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype
  )
}

function callId(value) {
  return (
    identifier(value) &&
    /^[\p{L}\p{N}\p{So}_.:-]+$/u.test(value) &&
    /[\p{L}\p{N}\p{So}]/u.test(value) &&
    !value.includes("..") &&
    safeDraft(value)
  )
}

function visible(source) {
  if (!record(source) || !publicSource(source, "assistant") || !unrestricted(source)) return false
  return [source, source.meta, source._meta, source.metadata].every(
    (value) => value == null || (record(value) && !restricted(value))
  )
}

const privateFlag =
  /^(?:prompt|message|title|rawInput|text)?(?:is)?(?:think|thoughts?|thinking|reasoning|analysis|secret|private|hidden|sensitive|redacted|internal|confidential|partial|truncated|abbreviated|incomplete|clipped)$/i

function restricted(value) {
  if (thoughtKind(value.kind) || thoughtKind(value.type)) return true
  return Object.keys(value).some(
    (key) => privateFlag.test(key.replaceAll("_", "")) && value[key] !== false
  )
}

function thoughtKind(kind) {
  return (
    typeof kind === "string" &&
    /(?:^|[_-])(?:think|thinking|thoughts?|reasoning|analysis)(?:[_-]|$)/i.test(kind)
  )
}

const thought =
  /(?:<|&(?:amp;)*lt;)\s*\/?\s*(?:think(?:ing)?|thoughts?|analysis|reasoning|system|internal|private|hidden)\b/i
const confidential =
  /(?:^|[^a-z])(?:secret|confidential|redacted|(?:private|internal|hidden|sensitive|agent|assistant)[ _-]*only|do[ _-]*not[ _-]*(?:share|show|display|leak))(?:$|[^a-z])/i
const privateLabel =
  /\b(?:thoughts?|thinking|analysis|reasoning|system|raw[ _-]?(?:input|output)|metadata)["']?\s*[:=]/i
const incomplete = /\((?:response )?(?:truncated|abbreviated|clipped)\)\s*$/i
const path = /(?:^|[\s("'=`])(?:~?\/|[a-z]:[\\/]|\\\\)\S|\bfile:\/\//i

function display(value) {
  if (typeof value !== "string" || !safeDraft(value)) return undefined
  const text = progressText(value)?.trim()
  if (!text || !safeDraft(text)) return undefined
  const probe = text
    .normalize("NFKC")
    .replace(/[*_~`\\\p{Default_Ignorable_Code_Point}]/gu, "")
    .replace(/%(?:25)*3c|&(?:amp;)*#(?:0*60|x0*3c);?/gi, "<")
  if (!probe.trim() || hasHiddenTag(probe) || thought.test(probe)) return undefined
  if (confidential.test(text) || confidential.test(probe) || privateLabel.test(probe))
    return undefined
  if (path.test(text) || path.test(probe) || incomplete.test(probe) || !safeDraft(probe))
    return undefined
  return text
}
