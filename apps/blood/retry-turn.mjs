import { hash } from "node:crypto"

import { assistantReferences } from "./assistant-media.mjs"
import { record } from "./capability-fields.mjs"
import { completeResource, publicSource } from "./conversation-visibility.mjs"
import {
  progressText,
  publicSnapshot,
  queueText,
  readablePreview,
  safeFileName
} from "./conversation.mjs"
import { available, chatMembership, destination, unblocked } from "./delivery-rules.mjs"
import { off } from "./initial-chat.mjs"
import { plainPrompt } from "./prompt-input.mjs"
import { unrestricted } from "./provisional-answer.mjs"
import { identifier } from "./question-fields.mjs"
import { hasHiddenTag } from "./quote-tags.mjs"
import { timestamp, validId } from "./records.mjs"
import { pluginLabels } from "./transcript-cards.mjs"
import { validAttachments } from "./upload-rules.mjs"
import { publicPlan } from "./working-plan.mjs"

export function retryTurn(expected, navigation, detail) {
  if (!snapshot(navigation) || !snapshot(detail) || !record(detail.session)) return undefined
  if (!detail.eventCursor || !quiet(detail)) return undefined
  const member = chatMembership(expected, navigation)
  if (!member || !matchingError(member.summary, detail.session)) return undefined

  const owner = localOwner(expected, navigation, member, detail.session)
  if (!owner) return undefined
  const user = precedingUser(detail)
  if (!user) return undefined
  const prompt = originalPrompt(user)
  if (!prompt) return undefined

  const item = detail.items.at(-1)
  const target = verifiedDestination(expected, navigation, detail, member.summary)
  if (!target) return undefined
  return {
    assistant: item.id,
    revision: item.revision,
    cursor: detail.eventCursor,
    kind: item.stopKind ?? "harnessFailed",
    detail: publicReason(item),
    prompt,
    destination: fingerprint(owner, target, detail.items.slice(detail.items.indexOf(user)))
  }
}

function count(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function snapshot(value) {
  return (
    record(value) &&
    count(value.eventCursor) &&
    value.deleted === undefined &&
    publicSource(value) &&
    unrestricted(value) &&
    available(value) &&
    unblocked(value)
  )
}

function quiet(row) {
  return (
    row.workingStartedAt == null &&
    row.pendingApproval == null &&
    off(row.turnActive) &&
    off(row.isGenerating) &&
    off(row.isSending) &&
    off(row.isConnecting) &&
    off(row.isSubmitting) &&
    off(row.talkingToAgent) &&
    (row.runtimeState === undefined || row.runtimeState === "idle")
  )
}

function matchingError(summary, session) {
  if (!quiet(summary) || !quiet(session)) return false
  if (summary.lastTurnFailure !== "error" || session.lastTurnFailure !== "error") return false
  if (
    summary.sidebarState !== session.sidebarState ||
    summary.hasUnreadError !== session.hasUnreadError
  )
    return false
  if (summary.latestAttentionSequence !== session.latestAttentionSequence) return false
  if (session.latestAttentionSequence !== undefined && !count(session.latestAttentionSequence))
    return false
  if (session.sidebarState === "errored") return session.hasUnreadError === true
  return ["idle", "unread"].includes(session.sidebarState) && session.hasUnreadError === false
}

function localOwner(route, navigation, { project, checkout, pane, summary }, session) {
  if (project.origin !== "codevisor") return undefined
  if (project.serverId !== undefined && project.serverId !== route.serverId) return undefined
  const workspace = navigation.workspaces.find((row) => row?.id === route.workspaceId)
  const location = project.locations.find((row) => row?.serverId === route.serverId)
  if (!validId(location?.id) || !timestamp(location.createdAt)) return undefined
  const alias = (row) =>
    row !== location && (sameId(row?.id, location.id) || sameId(row?.serverId, route.serverId))
  if (project.locations.some(alias)) return undefined
  if (![project, location, workspace, pane, checkout, summary, session].every(ordinary))
    return undefined
  if (
    ![summary, session].every(
      (row) => row.worktreeId === undefined || row.worktreeId === checkout.worktreeId
    )
  )
    return undefined
  if (summary.createdBy !== session.createdBy || !validId(session.agentSessionId)) return undefined
  if (summary.agentSessionId !== session.agentSessionId) return undefined

  const sharesAgent = (row) =>
    row !== summary &&
    sameId(row?.agentSessionId, session.agentSessionId) &&
    (!validId(row.serverId) || sameId(row.serverId, route.serverId))
  if (navigation.sessions.some(sharesAgent)) return undefined
  return {
    project: [
      route.serverId,
      route.projectId,
      location.id,
      location.createdAt,
      location.folderPath
    ],
    workspace: [
      route.workspaceId,
      route.workspaceCreated,
      workspace.mainSessionId,
      workspace.defaultCheckoutId,
      workspace.rootDirectory
    ],
    checkout: [route.checkout, route.checkoutCreated, route.root],
    pane: [route.pane, pane.checkoutId, pane.resourceServerId],
    session: [route.createdAt, session.createdBy, session.latestAttentionSequence]
  }
}

function sameId(value, id) {
  return typeof value === "string" && value.toLowerCase() === id.toLowerCase()
}

const protectedLabel = /^codevisor-(?:sandbox|runner|bot|restored-agent-session)(?:-|$)/i

function ordinary({ origin, ...row }) {
  if (origin !== undefined && origin !== "codevisor") return false
  if (!available(row) || !publicSource(row) || !unrestricted(row) || !timestamp(row.createdAt))
    return false
  if (row.deletedAt != null || row.retiredAt != null || row.archivedAt != null) return false
  if (!off(row.isArchived) || !off(row.isDetached) || !off(row.isRunner)) return false
  if (!off(row.isSandbox) || row.sandboxId != null || row.latestBotMessage != null) return false
  if (row.createdBy !== undefined && row.createdBy !== "user") return false
  if (row.createdByAgentId != null || row.createdByAgentMachineId != null) return false
  if (row.forkedFromAgentId != null || row.forkedFromAgentMachineId != null) return false
  if (row.labels === undefined) return true
  return (
    record(row.labels) &&
    Object.entries(row.labels).every(
      ([key, value]) => !protectedLabel.test(key) && typeof value === "string"
    )
  )
}

function precedingUser(detail) {
  const { items, conversation } = detail
  if (!Array.isArray(items) || !Array.isArray(conversation) || items.length < 2) return undefined
  if (detail.hasNewer !== false || (detail.sessionPlan != null && !publicPlan(detail)))
    return undefined
  const last = items.at(-1)
  if (last?.role !== "assistant" || !count(last.sequence)) return undefined
  if (detail.nextAfter !== undefined && detail.nextAfter !== "after:" + last.sequence)
    return undefined

  const index = items.findLastIndex((row) => row?.role === "user")
  if (index < 0 || !visibleItem(detail, index)) return undefined
  const user = items[index]
  if (!validId(user.messageId) || user.messageId !== conversation[index].messageId) return undefined
  if (items.some((row) => row !== user && sameId(row?.messageId, user.messageId))) return undefined
  if (!failedAttempts(detail, index)) return undefined
  return user
}

function failedAttempts(detail, index) {
  const { items } = detail
  let previous = items[index].createdAt
  for (let i = index + 1; i < items.length; i++) {
    const item = items[i]
    if (item?.role !== "assistant" || !visibleItem(detail, i)) return false
    if (empty(item.interactions)) {
      if (!eligibleFailure(item)) return false
    } else if (!answeredSection(item, items[i + 1])) return false
    if (
      item.sequence !== items[i - 1].sequence + 1 ||
      Date.parse(item.createdAt) < Date.parse(previous)
    )
      return false
    if (
      item.turnId !== undefined &&
      items.some((row) => row !== item && sameId(row?.turnId, item.turnId))
    )
      return false
    previous = item.endedAt
  }
  return true
}

function answeredSection(item, next) {
  if (
    next?.role !== "assistant" ||
    next.startedAt !== item.updatedAt ||
    next.createdAt !== item.updatedAt
  )
    return false
  if (
    !item.hasDetails ||
    !ended(item) ||
    item.turnId !== undefined ||
    stopFields.some((key) => item[key] !== undefined)
  )
    return false
  if (!empty(item.attachments) || progressText(item.text) !== item.text) return false
  if (!Array.isArray(item.interactions) || item.interactions.length !== 1) return false
  const [question] = item.interactions
  if (!publicSource(question) || !identifier(question.id) || question.kind !== "question")
    return false
  if (!publicSource(question.answer) || !publicSource(question.payload)) return false
  const { questions } = question.payload
  return (
    Array.isArray(questions) &&
    questions.length > 0 &&
    questions.every((spec) => publicSource(spec) && identifier(spec.id)) &&
    ["answered", "cancelled", "autoResolved", "replied"].includes(question.answer.outcome)
  )
}

const stopFields = ["stopKind", "stopReason", "stopDetail", "retryable"]
const itemFields = new Set([
  "id",
  "sessionId",
  "sequence",
  "role",
  "messageId",
  "text",
  "attachments",
  "createdAt",
  "updatedAt",
  "revision",
  "hasDetails",
  "isGenerating",
  "turnId",
  "startedAt",
  "endedAt",
  "initiatedBy",
  "phase",
  ...stopFields,
  "textResource",
  "textRevision",
  "textGeneration",
  "textPosition",
  "visible",
  "isVisible",
  "visibility",
  "audience",
  "annotations",
  "isSnapshot",
  "channel",
  "interactions",
  "setupRequests",
  "pluginSetups",
  "iosBuilds",
  "apps"
])

function publicRow(row) {
  if (!record(row) || !unrestricted(row)) return false
  const prototype = Object.getPrototypeOf(row)
  if (prototype !== Object.prototype && prototype !== null) return false
  return Object.keys(row).every((key) => row[key] === undefined || itemFields.has(key))
}

function fullText(item) {
  if (!readablePreview(item) || !completeResource(item) || marker(item.text)) return false
  const resource = item.textResource
  if (resource === undefined) return true
  if (!resource || !unrestricted(resource) || !item.text) return false
  const [field] = resource.fields
  if (!unrestricted(field) || !count(field.revision)) return false
  if (field.generation !== undefined && !count(field.generation)) return false
  return field.pageCount === undefined || (count(field.pageCount) && field.pageCount > 0)
}

function marker(text) {
  const plain = text.replace(/[*_`~\p{Default_Ignorable_Code_Point}]/gu, "")
  return (
    hasHiddenTag(plain) || /(?:<|&(?:amp;)*lt;)\s*\/?\s*system\b|^\s*Forked from\s/i.test(plain)
  )
}

function visibleItem(detail, index) {
  const item = detail.items[index]
  if (!publicRow(item) || !publicRow(detail.conversation[index])) return false
  if (!fullText(item) || !publicSnapshot(detail, index) || item.isGenerating !== false) return false
  if (!count(item.revision) || !item.revision || !count(item.sequence)) return false
  if (
    !timestamp(item.createdAt) ||
    !timestamp(item.updatedAt) ||
    typeof item.hasDetails !== "boolean"
  )
    return false
  if (item.initiatedBy !== undefined && item.initiatedBy !== "user") return false
  if (!empty(item.apps) && !completedApps(item)) return false
  if (item.role === "user" && !empty(item.interactions)) return false
  return [item.setupRequests, item.pluginSetups, item.iosBuilds].every(empty)
}

function completedApps(item) {
  if (item.role !== "assistant" || !Array.isArray(item.apps) || !item.hasDetails) return false
  if (item.apps.length > 16 || pluginLabels(item).length !== item.apps.length) return false
  return item.apps.every(
    (app) => unrestricted(app) && visibleText(app.machineId) && visibleText(app.toolName)
  )
}

function empty(rows) {
  return rows === undefined || (Array.isArray(rows) && !rows.length)
}

const turnLimit = "Reached the maximum number of turns."
const tokenLimit = "Response hit the output-token limit."
const accessFailure =
  /\b(?:403|forbidden|permission denied|access denied|not allowed|isn't allowed|disabled .+ access)\b/i

function eligibleFailure(item) {
  const forbidden = item.stopKind === "forbidden"
  if (!forbidden && item.stopKind !== undefined && item.stopKind !== "harnessFailed") return false
  const limited =
    item.stopReason === "max_turn_requests" &&
    item.stopDetail === turnLimit &&
    item.stopKind === undefined
  if (!limited && item.stopReason !== undefined && item.stopReason !== "end_turn") return false
  if (item.retryable !== undefined && item.retryable !== true) return false
  if (item.turnId !== undefined && !validId(item.turnId)) return false
  if (!ended(item)) return false
  if (item.messageId !== undefined && !visibleText(item.messageId)) return false
  if (item.attachments !== undefined && !assistantReferences(item.attachments)) return false
  if (progressText(item.text) !== item.text) return false
  if (item.stopDetail === undefined)
    return item.retryable === true && item.stopKind === "harnessFailed"
  if (
    limited ||
    (item.stopReason === "end_turn" &&
      item.stopDetail === tokenLimit &&
      item.stopKind === undefined)
  )
    return true
  return permittedDetail(item.stopDetail) && accessFailure.test(item.stopDetail) === forbidden
}

function ended(item) {
  if (!timestamp(item.endedAt) || Date.parse(item.updatedAt) < Date.parse(item.endedAt))
    return false
  const start = item.startedAt === undefined ? item.createdAt : item.startedAt
  return (
    timestamp(start) &&
    Date.parse(start) >= Date.parse(item.createdAt) &&
    Date.parse(start) <= Date.parse(item.endedAt)
  )
}

function visibleText(value) {
  return (
    typeof value === "string" && /[^\p{White_Space}\p{Default_Ignorable_Code_Point}]/u.test(value)
  )
}

const otherFailures = [
  /^\s*(?:cancelled|canceled|interrupted|refused|paused|retrying|reconnecting)\b/i,
  /\b(?:401|unauthorized|sign in|signed out|not signed in|authentication required)\b/i,
  /\b(?:usage (?:limit|budget)|session limit|quota|out of credits|insufficient balance)\b/i,
  /\b(?:declined to respond|output-token limit|maximum number of turns|paused for update)\b/i
]

function permittedDetail(text) {
  if (!visibleText(text) || marker(text)) return false
  if (progressText(text) !== text) return false
  return !otherFailures.some((pattern) => pattern.test(text))
}

const publicFailures = new Set([
  turnLimit,
  tokenLimit,
  "The Claude connection ended unexpectedly.",
  "Claude Code stopped unexpectedly.",
  "The agent stopped unexpectedly.",
  "The Claude API was overloaded.",
  "The Claude API returned a server error.",
  "Claude Code ended the turn unexpectedly.",
  "Muse stopped with an error."
])

function publicReason({ stopKind, stopDetail: text }) {
  if (stopKind === "forbidden")
    return "The agent refused the request. Check your account access before retrying."
  if (publicFailures.has(text)) return text
  if (text === "unexpected status 500 Internal Server Error") return "Internal server error."
  return "The agent stopped with an error."
}

function originalPrompt(item) {
  if (!Object.hasOwn(item, "text") || !Object.hasOwn(item, "messageId")) return undefined
  if (item.hasDetails || item.phase !== undefined || item.turnId !== undefined) return undefined
  if (item.startedAt !== undefined || item.endedAt !== undefined) return undefined
  if (stopFields.some((key) => item[key] !== undefined)) return undefined
  if (item.textResource && item.textResource.entryKey !== "message::" + item.messageId)
    return undefined
  const { text, messageId, attachments = [] } = item
  if (!validAttachments(attachments) || !attachments.every(publicAttachment)) return undefined
  const filesOnly = text === "" && attachments.length > 0
  if (!filesOnly && (!visibleText(text) || !plainPrompt(text))) return undefined
  if (queueText(item) !== text) return undefined
  if (!attachments.length) return { text, messageId }
  if (!Object.hasOwn(item, "attachments")) return undefined
  return { text, messageId, attachments: attachments.map(reference) }
}

function publicAttachment(file) {
  return safeFileName(file) && visibleText(file.name) && unrestricted(file) && !marker(file.name)
}

function reference({ fileId, name, sizeBytes, kind, mimeType }) {
  return { fileId, name, sizeBytes, kind, mimeType }
}

function verifiedDestination(expected, navigation, detail, summary) {
  const index = detail.items.length - 1
  const item = detail.items[index]
  const copy = detail.conversation[index]
  if (stopFields.some((key) => Object.hasOwn(copy, key) && copy[key] !== item[key]))
    return undefined

  const sessions = navigation.sessions.with(navigation.sessions.indexOf(summary), settled(summary))
  const page = {
    ...detail,
    session: settled(detail.session),
    items: detail.items.with(index, terminal(item)),
    conversation: detail.conversation.with(index, terminal(copy))
  }
  return destination(expected, { ...navigation, sessions }, page)
}

function settled(chat) {
  return { ...chat, lastTurnFailure: undefined, sidebarState: "idle", hasUnreadError: false }
}

function terminal(row) {
  const copy = { ...row }
  for (const key of stopFields) delete copy[key]
  copy.stopReason = "cancelled"
  return copy
}

function fingerprint(owner, target, responses) {
  return hash("sha256", JSON.stringify({ owner, target, responses }))
}
