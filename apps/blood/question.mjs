import { isDeepStrictEqual, types } from "node:util"

import { agentDetail } from "./bot-agent-scope.mjs"
import { claudeApproval, codexApproval } from "./question-approvals.mjs"
import { codexAsync } from "./question-async.mjs"
import {
  identifier,
  optionalText,
  questionText,
  providerId,
  publicText
} from "./question-fields.mjs"
import { isMessageUuid } from "./quote-tags.mjs"
import { workspaceAgentDetail } from "./workspace-agent.mjs"

const maxQuestions = 16
const maxOptions = 32
const maxItems = 64
const maxTitleBytes = 256
const maxHintBytes = 1024
const maxTextBytes = 4096
const blockUnits = 8192
const maxSnapshotBytes = 64 * 1024
const maxAnswerBytes = 32 * 1024

export function projectQuestion(detail, route) {
  const source = snapshot(detail, route)
  if (!source) return undefined
  return offer(structuredClone(source), detail.eventCursor, route)
}

function offer(source, cursor, route) {
  const { pending } = source
  const wire = Object.freeze({
    ...(source.approval ? { [source.approval]: true, message: pending.message } : { message: "" }),
    ...(codexAsync(pending) && { growing: true }),
    questions: Object.freeze(pending.questions.map(questionPage))
  })

  function matches(detail) {
    return isDeepStrictEqual(snapshot(detail, route), source) && detail.eventCursor >= cursor
  }

  function answer(detail, action) {
    if (!matches(detail)) return undefined
    const body = source.approval
      ? approvalDecision(pending, action)
      : translate(pending.questions, action)
    if (!body || !fits(body, maxAnswerBytes)) return undefined
    return { questionId: pending.questionId, body }
  }

  function extendsRequest(detail) {
    if (!codexAsync(pending) || detail.eventCursor < cursor) return false
    const next = snapshot(detail, route)
    if (!next || !codexAsync(next.pending) || next.pending.questionId !== pending.questionId)
      return false
    const prefix = next.pending.questions.slice(0, pending.questions.length)
    return (
      next.pending.questions.length > pending.questions.length &&
      isDeepStrictEqual(prefix, pending.questions) &&
      isDeepStrictEqual(next.owner, source.owner) &&
      isDeepStrictEqual(next.identity, source.identity)
    )
  }

  return Object.freeze({ wire, matches, answer, extendsRequest })
}

function questionPage(spec) {
  return Object.freeze({
    header: spec.header ?? "",
    question: spec.question,
    multi_select: spec.multiSelect ?? false,
    allows_other: spec.allowsOther,
    options: Object.freeze(spec.options.map(optionView))
  })
}

function optionView({ label, description }) {
  return Object.freeze({ label, hint: description ?? "" })
}

const detailFields = fields(
  "session pendingQuestion pendingPlanApproval items conversation hasMore hasNewer",
  "nextBefore nextAfter eventCursor stateUpdates setupActivities promptQueue",
  "backgroundTasks goal skills sessionPlan usage"
)
const sessionFields = fields(
  "id projectId serverId harnessId harnessAccountId agentSessionId title origin worktreeName",
  "workspaceId cwd checkoutId isArchived isDetached isBot createdBy labels configSelections",
  "unavailableConfigSelections createdAt updatedAt sidebarState sidebarStateChangedAt",
  "workingStartedAt usage latestAttentionSequence lastSeenAttentionSequence unreadCount",
  "hasUnreadError actionRequired actionRequiredKind pendingPlanApproval talkingToAgent"
)
const childFields = new Set([...sessionFields, "createdByAgentId", "createdByAgentMachineId"])
const ownerFields = fields(
  "id sessionId sequence role text createdAt updatedAt isGenerating hasDetails turnId startedAt",
  "endedAt planDocument planProposedAt planResumedAt",
  "attachments messageId phase textResource planResource textGeneration textRevision",
  "textPosition interactions revision"
)
const copyFields = fields("id role messageId text createdAt isGenerating attachments")
const attachmentFields = fields("fileId name mimeType sizeBytes kind")
const resourceFields = fields("itemId entryKey fields")
const textFields = fields("name encoding sizeBytes revision generation pageCount")
const interactionFields = fields("id kind payload")
const payloadFields = fields("questions")
const pendingFields = fields("sessionUpdate serverId questionId questions autoResolutionMs")
const specFields = fields("id header question options multiSelect allowsOther")
const optionFields = fields("label description")
const protectedLabel = /^codevisor-(?:sandbox|runner|bot|restored-agent-session)(?:-|$)/i
const sessionKeys = "id serverId projectId checkoutId createdAt harnessId agentSessionId cwd".split(
  " "
)
const providerKeys = ["harnessAccountId", "worktreeName"]
const identityKeys = [
  ...sessionKeys,
  ...providerKeys,
  "workspaceId",
  "createdByAgentId",
  "createdByAgentMachineId"
]

function snapshot(detail, route) {
  if (!record(detail, detailFields) || !off(detail.pendingPlanApproval)) return undefined
  if (detail.hasNewer !== false || !eligible(detail.session, route)) return undefined
  if (!positive(detail.eventCursor)) return undefined

  const { session, pendingQuestion: pending } = detail
  const review = session.actionRequiredKind === "approval"
  const approval = review ? approvalRequest(pending, session) : undefined
  if (review ? !approval : !providerRequest(pending, session)) return undefined
  const owner = questionOwner(detail, pending)
  if (!owner) return undefined

  const identity = identityKeys.map((key) => session[key])
  return { identity, owner, pending, approval }
}

function eligible(session, route) {
  const child = route?.botAgent ?? route?.workspaceAgent
  if (!record(session, child ? childFields : sessionFields) || session.origin !== "codevisor")
    return false
  if (!off(session.isArchived) || !off(session.isBot) || !off(session.isDetached)) return false
  if (!off(session.pendingPlanApproval) || !off(session.hasUnreadError)) return false
  if (!off(session.talkingToAgent) || session.workingStartedAt !== undefined) return false
  if (
    session.actionRequired !== true ||
    !["question", "approval"].includes(session.actionRequiredKind)
  )
    return false
  if (session.sidebarState !== "waitingForUser") return false
  if (!questionSession(session, route)) return false
  if (!sessionKeys.every((key) => identifier(session[key]))) return false
  if (!providerKeys.every((key) => session[key] === undefined || identifier(session[key])))
    return false

  if (session.labels === undefined) return true
  if (!record(session.labels)) return false
  return Object.entries(session.labels).every(
    ([key, value]) => !protectedLabel.test(key) && typeof value === "string"
  )
}

function questionSession(session, route) {
  const child = route?.botAgent ?? route?.workspaceAgent
  if (!child) {
    if (session.createdBy !== undefined && session.createdBy !== "user") return false
    return identifier(session.workspaceId)
  }
  if (session.createdBy !== "agent" || session.actionRequiredKind !== "question") return false
  if (session.workspaceId !== undefined && !identifier(session.workspaceId)) return false
  if (!child.identity || child.owner?.state !== "active" || !Array.isArray(child.chain))
    return false
  const current = route.botAgent ? agentDetail : workspaceAgentDetail
  if (!current(route, session) || session.createdByAgentId !== child.chain.at(-2)?.id) return false
  return session.createdByAgentMachineId === child.owner.server
}

function questionOwner({ items, conversation, session, eventCursor }, pending) {
  if (!list(items, maxItems) || !list(conversation, maxItems)) return undefined
  if (items.length !== conversation.length) return undefined
  const owner = items.at(-1)
  if (!publicTurn(owner, conversation.at(-1), eventCursor)) return undefined
  if (session.harnessId === "claude-code" && !uuidV4.test(owner.turnId)) return undefined

  const ids = new Set()
  let sequence = -1
  let found = false
  for (const [index, item] of items.entries()) {
    const copy = conversation[index]
    if (!alignedItem(item, copy, session.id, pending.questionId)) return undefined
    if (item !== owner && item.turnId === owner.turnId) return undefined
    if (!Number.isSafeInteger(item.sequence) || item.sequence <= sequence) return undefined
    sequence = item.sequence
    const key = item.id.toLowerCase()
    if (ids.has(key)) return undefined
    ids.add(key)
    if (item.interactions === undefined) continue
    if (!list(item.interactions, maxItems)) return undefined

    for (const entry of item.interactions) {
      if (!record(entry) || entry.kind !== "question" || !identifier(entry.id)) return undefined
      if (entry.id !== pending.questionId && resolved(entry.answer)) continue
      if (found || item !== owner || !sameQuestion(entry, pending)) return undefined
      found = true
    }
  }
  return found ? turnSnapshot(owner) : undefined
}

const turnFields = fields(
  "id turnId sequence createdAt startedAt endedAt messageId phase text textPosition",
  "textResource planDocument planResource attachments"
)

function turnSnapshot(item) {
  return Object.fromEntries(Array.from(turnFields, (key) => [key, item[key]]))
}

function alignedItem(item, copy, sessionId, questionId) {
  if (!record(item) || item.sessionId !== sessionId || !identifier(item.id)) return false
  if (!record(copy) || copy.id !== item.id) return false
  if (item.setupRequests === undefined) return true
  if (!list(item.setupRequests, maxItems)) return false
  return item.setupRequests.every((row) => resolved(row) && row.questionId !== questionId)
}

function resolved(answer) {
  if (!record(answer)) return false
  return ["answered", "cancelled", "autoResolved", "replied"].includes(answer.outcome)
}

function sameQuestion(entry, pending) {
  if (!record(entry, interactionFields) || entry.id !== pending.questionId) return false
  const { payload } = entry
  if (pending.message !== undefined)
    return (
      record(payload, approvalPayload) &&
      payload.message === pending.message &&
      approvalQuestions(payload.questions) &&
      isDeepStrictEqual(payload.questions, pending.questions)
    )
  if (!record(payload, payloadFields)) return false
  return (
    validQuestions(payload.questions) && isDeepStrictEqual(payload.questions, pending.questions)
  )
}

function publicTurn(item, copy, cursor) {
  if (!record(item, ownerFields) || !record(copy, copyFields)) return false
  if (!isMessageUuid(item.id) || !positive(item.revision) || !identifier(item.updatedAt))
    return false
  if (item.role !== "assistant" || item.hasDetails !== true || item.isGenerating !== false)
    return false
  if (![item.turnId, item.createdAt, item.startedAt, item.endedAt].every(identifier)) return false
  if (item.planProposedAt !== undefined && !identifier(item.planProposedAt)) return false
  if (item.planResumedAt !== undefined && !identifier(item.planResumedAt)) return false
  if (!validAttachments(item.attachments) || !validAttachments(copy.attachments)) return false
  if (!isDeepStrictEqual(item.attachments, copy.attachments)) return false
  if (!completeText(item, cursor) || !completePlan(item, cursor)) return false
  const shared = ["id", "role", "text", "messageId", "createdAt", "isGenerating"]
  return shared.every((key) => item[key] === copy[key])
}

function validAttachments(rows) {
  if (rows === undefined) return true
  if (!list(rows, maxItems)) return false
  return rows.every(
    (row) =>
      record(row, attachmentFields) &&
      ["image", "file"].includes(row.kind) &&
      [row.fileId, row.name, row.mimeType].every(identifier) &&
      natural(row.sizeBytes)
  )
}

function completeText(item, cursor) {
  const { text, textResource, textPosition, textRevision, textGeneration, messageId, phase } = item
  if (text === "") {
    return [textResource, textPosition, textRevision, textGeneration, messageId, phase].every(
      (value) => value === undefined
    )
  }
  if (!identifier(messageId) || !natural(textPosition) || !positive(textRevision)) return false
  if (textPosition > textRevision || ![undefined, "final", "commentary"].includes(phase))
    return false
  const field = completeResource(item.id, textResource, text, cursor)
  if (!field || field.revision !== textRevision || field.generation !== textGeneration) return false
  if (!text.trim()) return false
  if (textResource.entryKey === "message::" + messageId) return true
  return textResource.entryKey === messageId && messageId === "text:" + textPosition
}

export function completePlan({ id, planDocument, planResource }, cursor) {
  if (planDocument === undefined) return planResource === undefined
  if (!completeResource(id, planResource, planDocument, cursor)) return false
  return planResource.entryKey === "plan"
}

function completeResource(id, resource, text, cursor) {
  if (!record(resource, resourceFields) || resource.itemId !== id) return undefined
  if (!list(resource.fields, 1) || !publicText(text)) return undefined
  const [field] = resource.fields
  if (!record(field, textFields) || field.name !== "text" || field.encoding !== "text")
    return undefined
  if (!positive(field.revision) || field.revision > cursor || !natural(field.generation))
    return undefined
  if (field.sizeBytes !== text.length * 2 || field.pageCount !== pageCount(text)) return undefined
  return field
}

function pageCount(text) {
  let pages = 0
  for (let end = blockUnits; end < text.length; end += blockUnits) {
    if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--
    pages++
  }
  return pages + Number(text.length > 0)
}

const approvalPayload = fields("message questions")
const approvalPending = fields("sessionUpdate serverId questionId questions message")
const decisionFields = fields("decision")

function approvalQuestions(questions) {
  if (!list(questions, 1) || !record(questions[0])) return false
  const { options } = questions[0]
  return list(options, 3) && options.every((option) => record(option, optionFields))
}

function approvalRequest(pending, session) {
  if (
    !record(pending, approvalPending) ||
    pending.sessionUpdate !== "question" ||
    pending.serverId !== session.serverId ||
    !identifier(pending.questionId) ||
    !uuidV4.test(pending.questionId) ||
    !approvalQuestions(pending.questions)
  )
    return undefined
  if (session.harnessId === "claude-code")
    return claudeApproval(pending.questions[0], pending.message)
  if (session.harnessId === "codex") return codexApproval(pending.questions[0], pending.message)
  return undefined
}

function approvalDecision(pending, action) {
  if (!record(action, decisionFields)) return undefined
  if (!pending.questions[0].options.some((option) => option.label === action.decision))
    return undefined
  return { outcome: "answered", answers: { approval: { answers: [action.decision] } } }
}

function providerRequest(pending, session) {
  if (!record(pending, pendingFields) || pending.sessionUpdate !== "question") return false
  if (pending.serverId !== session.serverId) return false
  if (!providerId(pending.questionId) || !validQuestions(pending.questions)) return false
  if (pending.autoResolutionMs !== undefined && !positive(pending.autoResolutionMs)) return false
  if (!fits(pending, maxSnapshotBytes)) return false
  if (!pending.questions.every((spec) => providerId(spec.id)))
    return session.harnessId === "codex" && codexAsync(pending)
  if (session.harnessId === "claude-code") return claudeRequest(pending)
  return (
    session.harnessId === "codex" && pending.questions.every((q) => q.multiSelect === undefined)
  )
}

export const uuidV4 = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i

function claudeRequest({ questionId, questions, autoResolutionMs }) {
  if (autoResolutionMs !== undefined || !uuidV4.test(questionId)) return false
  const prompts = new Set()
  let previous = -1
  for (const spec of questions) {
    if (!spec.allowsOther || !/^question_(0|[1-9]\d*)$/.test(spec.id)) return false
    const index = Number(spec.id.slice("question_".length))
    if (!Number.isSafeInteger(index) || index <= previous) return false
    previous = index
    if (Object.hasOwn(Object.prototype, spec.question) || prompts.has(spec.question)) return false
    prompts.add(spec.question)
  }
  return true
}

function validQuestions(questions) {
  if (!list(questions, maxQuestions) || questions.length === 0) return false
  const ids = new Set()
  for (const spec of questions) {
    if (!record(spec, specFields) || !identifier(spec.id) || ids.has(spec.id)) return false
    if (spec.multiSelect !== undefined && spec.multiSelect !== true) return false
    if (typeof spec.allowsOther !== "boolean" || !validOptions(spec)) return false
    if (!optionalText(spec.header, maxTitleBytes)) return false
    if (!questionText(spec.question, maxTextBytes, true)) return false
    ids.add(spec.id)
  }
  return true
}

function validOptions({ options, allowsOther }) {
  if (!list(options, maxOptions) || (!options.length && !allowsOther)) return false
  const labels = new Set()
  for (const option of options) {
    if (!record(option, optionFields)) return false
    if (!questionText(option.label, maxTitleBytes)) return false
    if (!optionalText(option.description, maxHintBytes)) return false
    const label = option.label.normalize("NFKC").replace(/\s+/gu, " ").toLowerCase()
    if (labels.has(label) || (allowsOther && label === "other")) return false
    labels.add(label)
  }
  return true
}

const actionFields = fields("outcome answers")
const selectionFields = fields("question options other")

function translate(questions, action) {
  if (!record(action, actionFields)) return undefined
  if (action.outcome === "cancelled" && !Object.hasOwn(action, "answers"))
    return { outcome: "cancelled" }
  if (action.outcome !== "answered" || !list(action.answers, questions.length)) return undefined

  const entries = new Map()
  for (const selection of action.answers) {
    if (!record(selection, selectionFields)) return undefined
    if (!indexIn(selection.question, questions)) return undefined
    const spec = questions[selection.question]
    if (entries.has(spec.id)) return undefined
    const answers = selectedLabels(spec, selection)
    if (!answers?.length) return undefined
    entries.set(spec.id, { answers })
  }
  if (!entries.size) return undefined
  return { outcome: "answered", answers: Object.fromEntries(entries) }
}

function selectedLabels(spec, { options, other }) {
  if (!list(options, spec.options.length)) return undefined
  if (!options.every((index) => indexIn(index, spec.options))) return undefined
  const selected = new Set(options)
  if (selected.size !== options.length) return undefined
  if (!spec.multiSelect && selected.size + Number(other !== undefined) > 1) return undefined

  const labels = spec.options.filter((_, index) => selected.has(index)).map(({ label }) => label)
  if (other === undefined) return labels
  if (!spec.allowsOther || typeof other !== "string" || other.length > maxTextBytes)
    return undefined
  const typed = other.trim()
  if (!typed || Buffer.byteLength(typed) > maxTextBytes) return undefined
  const words = typed.replace(/\p{RGI_Emoji}/gv, "").trim()
  if (words && !questionText(words, maxTextBytes, true)) return undefined
  return [...labels, typed]
}

function indexIn(index, items) {
  return natural(index) && index < items.length
}

function natural(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function positive(value) {
  return natural(value) && value > 0
}

function off(value) {
  return value === undefined || value === false
}

function fits(value, limit) {
  return Buffer.byteLength(JSON.stringify(value)) <= limit
}

function fields(...groups) {
  return new Set(groups.join(" ").split(" "))
}

function dataField(object, key) {
  const descriptor = Object.getOwnPropertyDescriptor(object, key)
  return descriptor.enumerable && descriptor.value !== undefined
}

function record(value, allowed) {
  if (value === null || typeof value !== "object" || types.isProxy(value)) return false
  if (Object.getPrototypeOf(value) !== Object.prototype) return false
  return Reflect.ownKeys(value).every(
    (key) => typeof key === "string" && (!allowed || allowed.has(key)) && dataField(value, key)
  )
}

function list(value, limit) {
  if (types.isProxy(value) || !Array.isArray(value) || value.length > limit) return false
  if (Object.getPrototypeOf(value) !== Array.prototype) return false
  const keys = Reflect.ownKeys(value)
  if (keys.length !== value.length + 1) return false
  return keys.every((key, i) => key === "length" || (key === String(i) && dataField(value, key)))
}
