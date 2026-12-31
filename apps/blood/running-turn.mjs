import { hash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { record } from "./capability-fields.mjs"
import { publicSource } from "./conversation-visibility.mjs"
import {
  activeChat,
  available,
  builtInHarness,
  chatMembership,
  consistentFork,
  currentConfiguration,
  finishedGoal,
  finishedSetup,
  finishedTask,
  unblocked
} from "./delivery-rules.mjs"
import { off } from "./initial-chat.mjs"
import { timestamp, validId } from "./records.mjs"

export function runningTurn(route, navigation, detail) {
  return identifyTurn(route, navigation, detail, "submit")
}

export function stoppableTurn(route, navigation, detail) {
  const turn = identifyTurn(route, navigation, detail, "stop")
  if (!turn || detail.pendingQuestion) return undefined
  const { items } = detail
  const prompt = items.findLast((item) => item.role === "user")
  if (!prompt && route.botAgent) return undefined
  if (
    !prompt &&
    (items.length < 2 || detail.hasMore !== true || detail.nextBefore !== String(items[0].sequence))
  )
    return undefined
  for (let i = items.length - 2; i >= 0 && items[i] !== prompt; i--) {
    const part = items[i]
    if (part.stopReason != null || part.turnId != null || !timestamp(part.endedAt)) return undefined
    if (!part.interactions?.length && !part.setupRequests?.length && !part.pluginSetups?.length)
      return undefined
  }
  const anchor = prompt ?? items[0]
  const session = detail.session
  const provider = [
    session.id,
    session.createdAt,
    session.harnessId,
    session.harnessAccountId,
    session.agentSessionId,
    items.at(-1).turnId
  ]
  return {
    provider: hash("sha256", JSON.stringify(provider)),
    target: hash(
      "sha256",
      JSON.stringify([
        turn,
        anchor.id,
        anchor.messageId,
        anchor.sequence,
        anchor.createdAt,
        anchor.sentByAgentId,
        anchor.sentByAgentMachineId
      ])
    )
  }
}

function identifyTurn(route, navigation, detail, action) {
  if (!readyDetail(detail, action)) return undefined
  const active = activeAssistant(route, navigation, detail, action)
  if (!active) return undefined
  const { membership, location, assistant } = active
  const { summary } = membership
  const { session } = detail

  if (action === "stop") {
    if (!isDeepStrictEqual(summary.configSelections, session.configSelections)) return undefined
    return fingerprint(route, membership, location, session.harnessAccountId ?? null, assistant)
  }
  const configuration = currentConfiguration(summary, session, detail.stateUpdates)
  if (!configuration) return undefined
  return fingerprint(route, membership, location, configuration, assistant)
}

export function progressTurn(route, navigation, detail) {
  if (!snapshot(detail) || detail.hasNewer !== false || !record(detail.session)) return undefined
  const active = activeAssistant(route, navigation, detail)
  if (!active) return undefined
  const { membership, location, assistant } = active
  if (!publicChat(membership.summary) || !publicChat(detail.session)) return undefined
  return fingerprint(
    route,
    membership,
    location,
    detail.session.harnessAccountId ?? null,
    assistant
  )
}

function publicChat({ origin, ...chat }) {
  return origin === "codevisor" && publicSource(chat)
}

function activeAssistant(route, navigation, detail, action) {
  const membership = chatMembership(route, navigation)
  if (!membership || !snapshot(navigation)) return undefined

  const { summary, checkout } = membership
  const { session } = detail
  const location = localLocation(route, navigation, membership)
  if (!location || !workingChat(route, checkout, summary)) return undefined
  if (!workingChat(route, checkout, session)) return undefined
  if (!consistentFork(summary, session) || !establishedAgent(summary, session, navigation.sessions))
    return undefined

  const assistant = generatingAssistant(detail, route, action)
  if (!assistant || !sameStart(assistant, summary, session)) return undefined
  return { membership, location, assistant }
}

function snapshot(value) {
  return (
    record(value) &&
    publicSource(value) &&
    available(value) &&
    unblocked(value) &&
    value.deleted === undefined &&
    Number.isSafeInteger(value.eventCursor) &&
    value.eventCursor >= 0
  )
}

function readyDetail(detail, action) {
  if (!snapshot(detail) || detail.hasNewer !== false) return false
  if (!record(detail.session) || !queuedPrompts(detail.promptQueue, detail.session.id)) return false
  const stopping = action === "stop"
  if (
    detail.goal != null &&
    !finishedGoal(detail.goal) &&
    !(stopping && detail.goal.status === "active")
  )
    return false
  if (
    !optionalList(
      detail.backgroundTasks,
      (task) => finishedTask(task) || (stopping && task?.status === "running")
    )
  )
    return false
  return Array.isArray(detail.setupActivities) && detail.setupActivities.every(finishedSetup)
}

function queuedPrompts(queue, sessionId) {
  if (!Array.isArray(queue)) return false
  const ids = new Set()
  for (const row of queue) {
    if (!validId(row?.id) || row.sessionId !== sessionId) return false
    if (typeof row.text !== "string" || !timestamp(row.createdAt) || !timestamp(row.updatedAt))
      return false
    if (row.steered !== undefined && typeof row.steered !== "boolean") return false
    if (ids.has(row.id.toLowerCase()) || !humanPrompt(row)) return false
    ids.add(row.id.toLowerCase())
  }
  return true
}

function humanPrompt(row) {
  return (
    (row.origin === undefined || row.origin === "user") &&
    (row.role === undefined || row.role === "user") &&
    row.attribution == null &&
    row.sentByAgentId == null &&
    row.sentByAgentMachineId == null
  )
}

function localLocation(route, navigation, { project, pane, checkout }) {
  if (route.botAgent)
    return project.locations.find(
      (row) => row.serverId === route.serverId && validId(row.id) && timestamp(row.createdAt)
    )
  if (project.origin !== "codevisor") return undefined
  if (project.serverId !== undefined && project.serverId !== route.serverId) return undefined
  const workspace = navigation.workspaces.find((row) => row?.id === route.workspaceId)
  const location = project.locations.find((row) => row?.serverId === route.serverId)
  if (!validId(location?.id) || !timestamp(location.createdAt)) return undefined
  const alias = (row) =>
    row !== location && (sameId(row?.id, location.id) || sameId(row?.serverId, route.serverId))
  if (project.locations.some(alias)) return undefined
  if (
    ![project, location, workspace, pane, checkout].every(
      (row) =>
        ordinary(row) && row.forkedFromAgentId == null && row.forkedFromAgentMachineId == null
    )
  )
    return undefined
  return location
}

const protectedLabel = /^codevisor-(?:sandbox|runner|bot|restored-agent-session)(?:-|$)/i

function ordinary(row) {
  if (!available(row) || row.deletedAt != null || row.retiredAt != null) return false
  if (!off(row.isArchived) || row.archivedAt != null || !off(row.isDetached)) return false
  if (row.createdBy !== undefined && row.createdBy !== "user") return false
  if (row.createdByAgentId != null || row.createdByAgentMachineId != null) return false
  if (!off(row.isBot) || row.botId != null || row.latestBotMessage != null) return false
  if (!off(row.isRunner) || !off(row.isSandbox) || row.sandboxId != null) return false
  if (row.labels === undefined) return true
  if (!record(row.labels)) return false
  return Object.entries(row.labels).every(
    ([key, value]) => !protectedLabel.test(key) && typeof value === "string"
  )
}

function workingChat(route, checkout, chat) {
  if (!activeChat(route, checkout, chat) || (!route.botAgent && !ordinary(chat))) return false
  if (chat.worktreeId !== undefined && chat.worktreeId !== checkout.worktreeId) return false
  return (
    chat.sidebarState === "inProgress" &&
    off(chat.hasUnreadError) &&
    chat.lastTurnFailure == null &&
    off(chat.talkingToAgent)
  )
}

function establishedAgent(summary, session, sessions) {
  const { harnessId, harnessAccountId, agentSessionId } = session
  if (!builtInHarness(harnessId) || summary.harnessId !== harnessId) return false
  if (harnessAccountId !== undefined && !validId(harnessAccountId)) return false
  if (summary.harnessAccountId !== harnessAccountId) return false
  if (!validId(agentSessionId) || summary.agentSessionId !== agentSessionId) return false

  const sharesAgent = (row) =>
    row !== summary &&
    sameId(row?.agentSessionId, agentSessionId) &&
    (!validId(row.serverId) || sameId(row.serverId, session.serverId))
  return !sessions.some(sharesAgent)
}

function sameId(value, expected) {
  return typeof value === "string" && value.toLowerCase() === expected.toLowerCase()
}

function generatingAssistant({ items, conversation, session }, route, action) {
  if (!Array.isArray(items) || !Array.isArray(conversation)) return undefined
  if (!items.length || items.length !== conversation.length) return undefined
  const tail = items.at(-1)
  if (!liveAssistant(tail)) return undefined

  const ids = new Set()
  let previous = -1
  for (const [index, item] of items.entries()) {
    if (!alignedItem(item, conversation[index], session.id)) return undefined
    if (!Number.isSafeInteger(item.sequence) || item.sequence <= previous) return undefined
    if (ids.has(item.id.toLowerCase())) return undefined
    const earlier = index < items.length - 1
    if (earlier && (item.isGenerating !== false || sameId(item.turnId, tail.turnId)))
      return undefined
    ids.add(item.id.toLowerCase())
    previous = item.sequence
  }

  const prompt = items.findLast((item) => item.role === "user")
  if (prompt && !allowedPrompt(prompt, route.botAgent, action)) return undefined
  return tail
}

function allowedPrompt(prompt, agent, action) {
  if (action !== "stop") return humanExchange(prompt)
  if (humanPrompt(prompt)) return humanExchange(prompt)
  return verifiedParentPrompt(prompt, agent) !== undefined
}

export function verifiedParentPrompt(prompt, agent) {
  if (prompt.role !== "user" || agent?.identity?.createdBy !== "agent") return undefined
  const { sentByAgentId, sentByAgentMachineId, ...fields } = prompt
  const parent =
    validId(sentByAgentId) &&
    sentByAgentId === agent.chain.at(-2)?.id &&
    sentByAgentId === agent.identity.createdByAgentId &&
    sentByAgentMachineId === agent.owner.server &&
    sentByAgentMachineId === agent.identity.createdByAgentMachineId
  if (!parent || !humanExchange(fields)) return undefined
  return fields
}

function humanExchange(item) {
  if (item.initiatedBy !== undefined && item.initiatedBy !== "user") return false
  return publicSource(item, item.role)
}

function liveAssistant(item) {
  if (item?.role !== "assistant" || item.isGenerating !== true) return false
  if (!humanExchange(item) || !validId(item.turnId)) return false
  if (item.endedAt != null || item.stopReason != null || item.stopKind != null) return false
  return item.stopDetail == null && off(item.retryable)
}

function alignedItem(item, copy, sessionId) {
  if (!record(item) || !record(copy) || item.sessionId !== sessionId || !validId(item.id))
    return false
  if (!["assistant", "user"].includes(item.role) || typeof item.text !== "string") return false
  if (!timestamp(item.createdAt) || !unblocked(item) || !available(item)) return false
  if (item.state !== undefined || item.status !== undefined || item.turnState !== undefined)
    return false
  if (item.compaction !== undefined && !["completed", "failed"].includes(item.compaction))
    return false
  return resolvedRequests(item) && sameMessage(item, copy)
}

function sameMessage(item, copy) {
  const required = ["id", "role", "createdAt", "text", "isGenerating"]
  if (!required.every((key) => Object.hasOwn(copy, key))) return false
  if (item.role === "assistant" && item.messageId !== copy.messageId) return false
  if (!isDeepStrictEqual(item.attachments ?? [], copy.attachments ?? [])) return false
  return Object.keys(copy).every((key) => isDeepStrictEqual(copy[key], item[key]))
}

function resolvedRequests(item) {
  const answered = (row) => row?.kind === "question" && resolved(row.answer)
  return (
    optionalList(item.interactions, answered) &&
    optionalList(item.setupRequests, resolved) &&
    optionalList(item.pluginSetups, (setup) => setup?.state === "connected")
  )
}

function resolved(answer) {
  return ["answered", "cancelled", "autoResolved", "replied"].includes(answer?.outcome)
}

function optionalList(rows, predicate) {
  return rows === undefined || (Array.isArray(rows) && rows.every(predicate))
}

function sameStart(item, summary, session) {
  const { startedAt, planProposedAt, planResumedAt } = item
  if (!atOrAfter(startedAt, item.createdAt)) return false
  if (planProposedAt !== undefined && !atOrAfter(planProposedAt, startedAt)) return false
  if (planResumedAt !== undefined && !atOrAfter(planResumedAt, planProposedAt ?? startedAt))
    return false
  const working = planResumedAt ?? planProposedAt ?? startedAt
  return summary.workingStartedAt === working && session.workingStartedAt === working
}

function atOrAfter(value, start) {
  return timestamp(value) && Date.parse(value) >= Date.parse(start)
}

function fingerprint(route, { project, checkout, pane, summary }, location, configuration, item) {
  const identity = {
    project: [route.serverId, project.id, project.createdAt],
    location: [location.id, location.createdAt, location.folderPath],
    workspace: [route.workspaceId, route.workspaceCreated],
    checkout: [checkout.id, checkout.createdAt, checkout.path],
    worktree: [checkout.worktreeId, checkout.worktreeName],
    pane: pane && [pane.id, pane.createdAt],
    botAgent: route.botAgent,
    session: [summary.id, summary.createdAt, summary.agentSessionId, summary.harnessId],
    forkedFrom: summary.forkedFromAgentId,
    configuration,
    turn: [item.turnId, item.id, item.sequence, item.createdAt, item.startedAt]
  }
  return hash("sha256", JSON.stringify(identity))
}
