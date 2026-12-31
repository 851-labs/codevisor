import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { publicSource } from "./conversation-visibility.mjs"
import { publicSnapshot } from "./conversation.mjs"
import { completePlan, uuidV4 } from "./question.mjs"
import { isMessageUuid } from "./quote-tags.mjs"
import { timestamp, validId } from "./records.mjs"

const exitPlan = {
  allowsOther: false,
  header: "Plan",
  id: "exit_plan_mode",
  isApproval: true,
  options: [
    { description: "Start building", label: "Implement plan" },
    { description: "Keep refining in plan mode", label: "Keep planning" }
  ],
  question: "Ready to implement this plan?"
}

function openTurn(item, cursor) {
  return (
    item?.role === "assistant" &&
    item.isGenerating === true &&
    item.stopReason == null &&
    item.stopKind == null &&
    item.stopDetail == null &&
    item.endedAt == null &&
    item.planResumedAt == null &&
    !item.retryable &&
    isMessageUuid(item.id) &&
    validId(item.turnId) &&
    uuidV4.test(item.turnId) &&
    timestamp(item.startedAt) &&
    timestamp(item.planProposedAt) &&
    Date.parse(item.planProposedAt) >= Date.parse(item.startedAt) &&
    publicSource(item, "assistant") &&
    (item.initiatedBy == null || item.initiatedBy === "user") &&
    typeof item.planDocument === "string" &&
    !!item.planDocument.trim() &&
    completePlan(item, cursor)
  )
}

function resolved(rows, questionId) {
  if (rows === undefined) return true
  if (!Array.isArray(rows)) return false
  return rows.every((row) => {
    if (!row || row.id === questionId || row.questionId === questionId) return false
    return ["answered", "cancelled", "autoResolved", "replied"].includes(
      row.answer?.outcome ?? row.outcome
    )
  })
}

export function openClaudePlan(page) {
  const { items, conversation, pendingQuestion: pending, session } = page
  const questionId = pending?.questionId
  if (
    session?.harnessId !== "claude-code" ||
    !validId(questionId) ||
    !uuidV4.test(questionId) ||
    !isDeepStrictEqual(pending, {
      questionId,
      questions: [exitPlan],
      sessionUpdate: "question",
      serverId: session.serverId
    }) ||
    !Array.isArray(conversation) ||
    !Array.isArray(items) ||
    conversation.length !== items.length ||
    !openTurn(items.at(-1), page.eventCursor)
  )
    return false
  const ids = new Set()
  let previous = -1
  for (const [i, item] of items.entries()) {
    if (
      !validId(item?.id) ||
      ids.has(item.id.toLowerCase()) ||
      item.sessionId !== session.id ||
      !Number.isSafeInteger(item.sequence) ||
      item.sequence <= previous ||
      item.isGenerating !== (i === items.length - 1) ||
      !resolved(item.interactions, questionId) ||
      !resolved(item.setupRequests, questionId) ||
      !publicSnapshot(page, i)
    )
      return false
    ids.add(item.id.toLowerCase())
    previous = item.sequence
  }
  return true
}

export function answerPlan(questionId, build, note) {
  const entry = { answers: [build ? "Implement plan" : "Keep planning"] }
  if (note) entry.note = note
  return {
    path: "/questions/" + questionId + "/answer",
    body: { outcome: "answered", answers: { exit_plan_mode: entry }, clientActionId: randomUUID() }
  }
}
