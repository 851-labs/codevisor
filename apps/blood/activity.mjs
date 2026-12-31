import { toolSummary, workedSteps } from "./activity-groups.mjs"
import { toolResult } from "./activity-results.mjs"
import { completeResource, publicSource } from "./conversation-visibility.mjs"
import { hasHiddenTag } from "./quote-tags.mjs"
import { validId } from "./records.mjs"

const stepLimit = 64

export function detailKey(item) {
  if (
    item.role !== "assistant" ||
    item.hasDetails !== true ||
    !validId(item.id) ||
    !validId(item.sessionId) ||
    !Number.isSafeInteger(item.revision) ||
    item.revision < 0
  )
    return undefined
  return turnPrefix(item.sessionId, item.id) + item.revision
}

export function activityTarget(key) {
  if (typeof key !== "string") throw new Error("Invalid activity identifier")
  const [prefix, chat, id, revision, ...suffix] = key.split(":")
  if (prefix !== "work" || !validId(chat) || !validId(id) || !decimal(revision))
    throw new Error("Invalid activity identifier")

  const target = { chat, id, revision: Number(revision) }
  if (!suffix.length) return target

  const [position, digest] = suffix
  if (suffix.length !== 2 || !decimal(position) || !/^[a-f0-9]{64}$/.test(digest))
    throw new Error("Invalid activity identifier")
  return { ...target, position: Number(position), digest }
}

export async function readActivity(key, reply, read, options = {}) {
  const target = activityTarget(key)
  const { chat, id, revision } = target
  const parent = turnPrefix(chat, id) + revision
  if (!displayedTurn(reply, target, parent)) throw new Error("The turn is no longer available")

  const data = await read("sessions/" + chat + "/transcript/" + id + "/details?after=latest")
  if (!currentPage(data, target)) throw new Error("Turn changed while loading activity")

  const { steps, truncated, selected } = projectActivity(data, target, parent, options)
  if (target.position === undefined) return { route: key, ok: true, steps, truncated }
  if (selected?.route !== key || !offersResult(steps, key))
    throw new Error("Tool result is no longer available")
  return selected
}

function turnPrefix(chat, id) {
  return "work:" + chat + ":" + id + ":"
}

function decimal(value) {
  return /^(0|[1-9]\d{0,15})$/.test(value) && Number.isSafeInteger(Number(value))
}

function displayedTurn(reply, { chat, id }, parent) {
  if (reply?.ok !== true || reply.route !== chat || !Array.isArray(reply.lines)) return false
  const prefix = turnPrefix(chat, id)
  const matches = reply.lines.filter(
    (line) => typeof line?.detail === "string" && line.detail.startsWith(prefix)
  )
  return matches.length === 1 && matches[0].user === false && matches[0].detail === parent
}

export function currentPage(data, { chat, id, revision }) {
  return (
    data?.itemId === id &&
    data.revision === revision &&
    (data.sessionId === undefined || data.sessionId === chat) &&
    data.nextAfter == null &&
    !data.partial &&
    !data.truncated &&
    Array.isArray(data.entries)
  )
}

function projectActivity(data, target, parent, options) {
  const { rows, calls } = activityRows(data.entries, target)
  const truncated = rows.length > stepLimit || data.previousBefore != null
  const visible = rows
    .filter(({ entry }) => !options.agents || entry.payload.parentToolCallId == null)
    .slice(-stepLimit)
  const includeToolIds = options?.includeToolIds === true && publicActivitySource(data)
  let selected
  for (const { entry, step } of visible) {
    const id = entry.payload.toolCallId
    if (calls.get(id) !== entry) continue
    if (includeToolIds && publicToolCall(entry)) step.toolCallId = id
    if (
      step.kind === "agent" &&
      includeToolIds &&
      options.agents &&
      data.eventCursor !== undefined
    ) {
      const viewer = options.agents(data, entry)
      if (viewer) {
        step.agent = viewer.agent
        step.text = viewer.title
        step.standalone = true
        continue
      }
    }
    const result = toolResult(parent, entry, step)
    if (!result) continue
    step.result = result.route
    if (entry.position === target.position) selected = result
  }
  const steps = workedSteps(visible.map(({ step }) => step))
  return { steps, truncated, selected }
}

function activityRows(entries, { id, chat }) {
  let cursor = -1
  const calls = new Map()
  const rows = []
  for (const entry of entries) {
    if (!Number.isSafeInteger(entry?.position) || entry.position <= cursor)
      throw new Error("Unexpected activity order")
    cursor = entry.position
    const payload = entry.payload
    if (payload?.chatItemId != null && payload.chatItemId !== id)
      throw new Error("Activity belongs to a different turn")
    if (payload?.sessionId != null && payload.sessionId !== chat)
      throw new Error("Activity belongs to a different chat")

    indexCall(calls, entry)
    let step
    if (payload?.sessionUpdate === "agent_message_patch") {
      if (publicSource(entry, "assistant")) step = commentary(entry, id)
    } else if (payload?.sessionUpdate === "tool_call") step = toolSummary(payload)
    if (step) rows.push({ entry, step })
  }
  return { rows, calls }
}

function indexCall(calls, entry) {
  const id = entry.payload?.toolCallId
  if (typeof id === "string") calls.set(id, calls.has(id) ? null : entry)
  if (typeof entry.key !== "string" || !entry.key.startsWith("tool:")) return
  const stored = entry.key.slice("tool:".length)
  if (stored !== id) calls.set(stored, null)
}

function publicToolCall(entry) {
  const { payload } = entry
  if (payload.sessionUpdate !== "tool_call" || !Object.hasOwn(payload, "toolCallId")) return false
  if (!validId(payload.toolCallId) || !consistentSnapshot(entry)) return false
  return publicActivitySource(entry) && publicActivitySource(payload)
}

function consistentSnapshot({ key, position, revision, payload }) {
  if (key !== undefined && key !== "tool:" + payload.toolCallId) return false
  if (payload.offset != null || payload.totalLength != null || payload.textResource != null)
    return false
  if (payload.statePosition !== undefined && payload.statePosition !== position) return false
  if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 0)) return false
  return payload.stateRevision === undefined || payload.stateRevision === revision
}

const restrictedFlag =
  /^(?:is)?(?:secret|sensitive|confidential|redacted|private|hidden|internal|nested|incomplete|clipped|partial|truncated)$/i
const parentFields = ["parentToolUseId", "parent_tool_use_id", "parent_tool_call_id"]

function publicActivitySource(value) {
  if (!publicSource(value, "assistant") || restrictedActivity(value)) return false
  for (const meta of [value.meta, value._meta, value.metadata]) {
    if (meta == null) continue
    if (meta.meta != null || meta._meta != null || meta.metadata != null) return false
    if (restrictedActivity(meta)) return false
  }
  return true
}

function restrictedActivity(source) {
  if (parentFields.some((key) => source[key] != null)) return true
  return Object.keys(source).some((key) => restrictedFlag.test(key) && source[key] !== false)
}

function offersResult(steps, key) {
  return steps.some(
    (step) => step.result === key || step.labels?.some((label) => label.result === key)
  )
}

export function commentary({ payload, key, revision }, id) {
  const { detailResource, ...note } = payload
  if (
    payload.chatItemId !== id ||
    payload.phase !== "commentary" ||
    payload.offset !== 0 ||
    typeof payload.text !== "string" ||
    payload.totalLength !== payload.text.length ||
    payload.text.length > 4096 ||
    !publicSource(note, "assistant") ||
    !completeResource({
      id,
      role: "assistant",
      messageId: note.messageId,
      text: note.text,
      textRevision: revision,
      textGeneration: note.generation,
      textResource: detailResource
    }) ||
    (detailResource != null && detailResource.entryKey !== key) ||
    hasHiddenTag(payload.text)
  )
    return undefined
  const text = payload.text.toWellFormed().trim()
  return text ? { kind: "commentary", text } : undefined
}
