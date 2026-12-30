import { isDeepStrictEqual } from "node:util"

import { completedCompaction, forkMarker, publicSource } from "./conversation-visibility.mjs"
import { completePlan } from "./question.mjs"
import { timestamp as isoTimestamp, validId } from "./records.mjs"

export function settledTranscript(detail) {
  const { items, conversation } = detail
  if (!Array.isArray(items) || !Array.isArray(conversation)) return false
  if (!items.length || items.length !== conversation.length) return false
  const ids = new Set()
  let previous = -1
  for (const [index, item] of items.entries()) {
    if (!settledItem(item, conversation[index], detail.session.id)) return false
    if (!Number.isSafeInteger(item.sequence) || item.sequence <= previous) return false
    if (ids.has(item.id.toLowerCase())) return false
    ids.add(item.id.toLowerCase())
    previous = item.sequence
  }
  let index = items.length - 1
  while (index > 0 && items[index].origin === "fork") {
    if (!forkMarker(items[index]) || items[index].sequence !== items[index - 1].sequence + 1)
      return false
    index--
  }
  return terminalAssistant(items[index], items[index - 1], detail.eventCursor)
}

function all(rows, predicate) {
  return rows === undefined || (Array.isArray(rows) && rows.every(predicate))
}

function resolved(answer) {
  return ["answered", "cancelled", "autoResolved", "replied"].includes(answer?.outcome)
}

function sameMessage(item, message) {
  if (!message || typeof message !== "object" || !validId(item.id) || !timestamp(item.createdAt))
    return false
  if (!["user", "assistant"].includes(item.role) || typeof item.text !== "string") return false
  const required = ["id", "role", "text", "createdAt"]
  if (!required.every((key) => Object.hasOwn(message, key))) return false
  if (message.isGenerating !== false || item.isGenerating !== false) return false
  if (item.role === "assistant" && item.messageId !== message.messageId) return false
  if (!isDeepStrictEqual(item.attachments ?? [], message.attachments ?? [])) return false
  return Object.keys(message).every((key) => isDeepStrictEqual(message[key], item[key]))
}

function settledItem(item, message, sessionId) {
  if (item?.sessionId !== sessionId || !sameMessage(item, message)) return false
  if (item.status !== undefined || item.turnState !== undefined || item.state !== undefined)
    return false
  if (item.compaction !== undefined && !["completed", "failed"].includes(item.compaction))
    return false
  if (!all(item.setupRequests, resolved)) return false
  const answered = (row) => row?.kind === "question" && resolved(row.answer)
  if (!all(item.interactions, answered)) return false
  return all(item.pluginSetups, (setup) => setup?.state === "connected")
}

function resumedAfterQuestion(item, prior) {
  if (
    item.text !== "" ||
    item.hasDetails !== false ||
    item.phase !== undefined ||
    item.messageId !== undefined
  )
    return false
  if (!timestamp(item.turnId) || !timestamp(item.startedAt) || item.startedAt !== item.createdAt)
    return false
  if (
    prior?.role !== "assistant" ||
    prior.sequence + 1 !== item.sequence ||
    prior.updatedAt !== item.startedAt
  )
    return false
  if (prior.turnId !== undefined && prior.turnId !== item.turnId) return false
  if (
    prior.stopReason != null ||
    prior.stopKind != null ||
    prior.hasDetails !== true ||
    !timestamp(prior.endedAt)
  )
    return false
  return (
    prior.interactions?.some(
      (row) => row.kind === "question" && !!row.id && resolved(row.answer)
    ) === true
  )
}

function terminalAssistant(item, prior, cursor) {
  if (item.role !== "assistant" || item.origin != null) return false
  if (item.initiatedBy !== undefined && item.initiatedBy !== "user") return false
  if (item.attribution != null || item.sentByAgentId != null || item.sentByAgentMachineId != null)
    return false
  if (
    item.stopKind != null ||
    item.stopDetail != null ||
    (item.retryable !== undefined && item.retryable !== false)
  )
    return false
  if (item.compaction != null) return completedCompaction(item)
  if (item.phase === "commentary") return settledCommentary(item)
  if (item.phase !== undefined && item.phase !== "final") return false
  if (item.stopReason === "cancelled") return item.text !== "" || item.textResource == null
  if (!item.text.trim()) {
    if (item.stopReason !== "end_turn" || !timestamp(item.endedAt)) return false
    return (
      item.textResource == null &&
      (item.hasDetails === true || resumedAfterQuestion(item, prior) || completedPlan(item, cursor))
    )
  }
  return item.stopReason === undefined || item.stopReason === "end_turn"
}

export function completedPlan(item, cursor) {
  return (
    item?.role === "assistant" &&
    item.isGenerating === false &&
    item.stopReason === "end_turn" &&
    isoTimestamp(item.endedAt) &&
    isoTimestamp(item.planProposedAt) &&
    item.stopDetail == null &&
    item.stopKind == null &&
    !item.retryable &&
    item.planResumedAt == null &&
    timestamp(item.turnId) &&
    publicSource(item, "assistant") &&
    (item.initiatedBy == null || item.initiatedBy === "user") &&
    Number.isSafeInteger(cursor) &&
    typeof item.planDocument === "string" &&
    !!item.planDocument.trim() &&
    completePlan(item, cursor)
  )
}

function settledCommentary(item) {
  if (item.stopReason !== "end_turn" && item.stopReason !== "cancelled") return false
  if (!isoTimestamp(item.endedAt) || !item.text.trim()) return false
  return typeof item.messageId === "string" && item.messageId.trim() !== ""
}

function timestamp(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 256 &&
    !/\s|\p{Cc}/u.test(value)
  )
}
