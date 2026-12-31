import { commentary, currentPage } from "./activity.mjs"
import { publicSource } from "./conversation-visibility.mjs"
import { progressText } from "./conversation.mjs"
import { safeDraft, unrestricted } from "./provisional-answer.mjs"

const imageKind = "image_generation"
const descriptions = new Map([
  ["read", ["Reading a file", "Read a file"]],
  ["search", ["Searching code", "Searched code"]],
  ["web_search", ["Searching the web", "Searched the web"]],
  ["execute", ["Running a command", "Ran a command"]],
  ["edit", ["Editing a file", "Edited a file"]],
  ["fetch", ["Fetching a resource", "Fetched a resource"]],
  ["delete", ["Deleting a file", "Deleted a file"]],
  ["move", ["Moving a file", "Moved a file"]],
  ["agent", ["Running an agent", "Ran an agent"]],
  [imageKind, ["Generating image…", "Generated image"]],
  ["other", ["Using a tool", "Used a tool"]]
])

export function workingSteps(data, target) {
  if (!currentPage(data, target) || data.eventCursor !== target.cursor) return undefined
  if (!publicSource(data) || !unrestricted(data) || data.entries.length > 64) return undefined
  const groups = []
  const entries = orderedEntries(data)
  const seen = new Set()
  let position = -1
  for (const entry of entries) {
    if (!ownsEntry(entry, target) || seen.has(entry.key) || entry.position <= position)
      return undefined
    position = entry.position
    seen.add(entry.key)
    if (
      entry.key === "plan" &&
      entry.payload.sessionUpdate === "plan_document" &&
      entry.payload.parentToolCallId == null
    ) {
      groups.length = 0
      continue
    }
    const row = liveRow(entry, target)
    if (!row) continue
    if (row.kind === "agent" && target.agents) {
      const viewer = target.agents(data, entry)
      if (viewer) {
        row.agent = viewer.agent
        row.text = viewer.title
      }
    }
    const prior = groups.at(-1)
    if (canGroup(prior, row)) {
      prior.count++
      if (prior.kind !== row.kind) prior.kind = "other"
    } else groups.push(row)
  }

  const visible = []
  let notes = 0
  let remaining = 8192
  for (let i = groups.length - 1; i >= 0 && visible.length < 7; i--) {
    const row = groups[i]
    if (row.kind === "commentary") notes++
    const step = row.count > 1 ? summarize(row) : row
    const { kind, text, failed } = step
    remaining -= Buffer.byteLength(JSON.stringify(text))
    if (remaining < 0) break
    const result = failed ? { kind, text, failed } : { kind, text }
    if (step.agent) result.agent = step.agent
    visible.push(result)
    if (notes === 3) break
  }
  return visible.toReversed()
}

function orderedEntries({ entries, previousBefore }) {
  if (previousBefore == null) return entries
  const parents = new Set()
  for (const row of entries) {
    const parent = row?.payload?.parentToolCallId
    if (typeof parent === "string") parents.add("tool:" + parent)
  }
  let count = 0
  for (const row of entries) {
    if (!parents.has(row?.key) || row.payload?.sessionUpdate !== "tool_call") break
    count++
  }
  if (count < 2) return entries
  return [
    ...entries.slice(0, count).toSorted((a, b) => a.position - b.position),
    ...entries.slice(count)
  ]
}

function ownsEntry(entry, { id, chat, cursor }) {
  if (!entry || typeof entry.key !== "string" || !entry.key || entry.key.length > 1024) return false
  const { payload, position, revision } = entry
  if (!Number.isSafeInteger(position) || position < 0) return false
  if (!Number.isSafeInteger(revision) || revision < position || revision > cursor) return false
  return (
    !!payload &&
    typeof payload === "object" &&
    !Array.isArray(payload) &&
    (payload.chatItemId == null || payload.chatItemId === id) &&
    (payload.sessionId == null || payload.sessionId === chat)
  )
}

function liveRow(entry, { id, answer }) {
  const { payload, revision, position, key } = entry
  if (
    !publicSource(entry) ||
    !unrestricted(entry) ||
    !unrestricted(payload) ||
    payload.statePosition !== position ||
    payload.stateRevision !== revision
  )
    return undefined
  if (payload.sessionUpdate === "tool_call") return toolRow(payload, key, id)
  if (payload.sessionUpdate !== "agent_message_patch" || payload.phase !== "commentary")
    return undefined
  if (typeof payload.messageId !== "string" || !payload.messageId) return undefined
  if (answer && conflictsWithAnswer(entry, answer)) return undefined
  if (
    key !== "message::" + payload.messageId &&
    !(key === payload.messageId && /^text:\d+$/.test(key))
  )
    return undefined
  if (!Number.isSafeInteger(payload.generation) || payload.generation < 0) return undefined
  if (!unrestricted(payload.detailResource) || !commentary(entry, id)) return undefined
  if (!unrestricted(payload.detailResource.fields[0]) || !safeDraft(payload.text)) return undefined
  const text = progressText(payload.text)?.trim()
  if (!text || !safeDraft(text) || Buffer.byteLength(text) > 4096) return undefined
  return { kind: "commentary", text }
}

function conflictsWithAnswer({ payload, position, key }, answer) {
  return (
    payload.messageId === answer.messageId ||
    key === answer.textResource?.entryKey ||
    position === answer.textPosition ||
    payload.text === answer.text
  )
}

function publicTool(fields) {
  if (fields.kind !== "agent" || fields._meta?.codevisorSubagent == null)
    return publicSource(fields, "assistant")

  const { codevisorSubagent, ...meta } = fields._meta
  if (!publicSource(codevisorSubagent) || typeof codevisorSubagent.taskId !== "string") return false
  if (!codevisorSubagent.taskId.trim()) return false
  return publicSource({ ...fields, _meta: meta }, "assistant")
}

function toolRow(payload, key, id) {
  const { toolCallId, status, detailResource, ...fields } = payload
  if (typeof toolCallId !== "string" || !toolCallId || key !== "tool:" + toolCallId)
    return undefined
  if (payload.isSnapshot !== true || !publicTool(fields)) return undefined
  if (
    detailResource != null &&
    (detailResource.itemId !== id ||
      detailResource.entryKey !== key ||
      !publicSource(detailResource) ||
      !unrestricted(detailResource))
  )
    return undefined
  const active = status === "pending" || status === "in_progress"
  if (!active && !["completed", "failed", "cancelled"].includes(status)) return undefined
  const kind = descriptions.has(payload.kind) ? payload.kind : "other"
  const subject = kind === imageKind ? "Image generation" : "Tool"
  const execution = payload._meta?.codevisorExecution ?? payload.meta?.codevisorExecution
  if (status === "failed" || execution?.state === "failed")
    return { kind, text: subject + " failed", failed: true }
  if (status === "cancelled") return { kind, text: subject + " cancelled" }
  return { kind, active, count: 1, text: descriptions.get(kind)[active ? 0 : 1] }
}

function canGroup(prior, row) {
  if (row.agent || prior?.agent || row.active === undefined || prior?.active !== row.active)
    return false
  if (prior.kind === row.kind) return true
  return prior.kind !== imageKind && row.kind !== imageKind
}

function summarize({ kind, active, count }) {
  if (kind === imageKind)
    return { kind, text: active ? `Generating ${count} images…` : `Generated ${count} images` }
  if (kind === "read") return { kind, text: (active ? "Reading " : "Read ") + count + " files" }
  if (kind === "edit") return { kind, text: (active ? "Editing " : "Edited ") + count + " files" }
  if (kind === "execute")
    return { kind, text: (active ? "Running " : "Ran ") + count + " commands" }
  return { kind, text: (active ? "Using " : "Used ") + count + " tools" }
}
