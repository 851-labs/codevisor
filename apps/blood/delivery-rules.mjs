import { createHash } from "node:crypto"
import { realpathSync, statSync } from "node:fs"
import { posix } from "node:path"
import { isDeepStrictEqual } from "node:util"

import { agentDetail, agentMembership } from "./bot-agent-scope.mjs"
import { builtInHarness } from "./built-in-harness.mjs"
import { record } from "./capability-fields.mjs"
import { userFork } from "./conversation-visibility.mjs"
import { settledTranscript } from "./delivery-turn.mjs"
import { available, off } from "./initial-chat.mjs"
import { availableParameters, selectFields } from "./model-catalog.mjs"
import { validId } from "./records.mjs"
import { remoteCheckout } from "./remote-checkout.mjs"
import { withWorkspaceAgent, workspaceAgentDetail } from "./workspace-agent.mjs"

export { available, builtInHarness }

export function checkoutIdentity(path, owner) {
  const remote = remoteCheckout(path, owner)
  if (remote) return remote
  if (realpathSync.native(path) !== path) throw new Error("Checkout moved")
  const folder = statSync(path, { bigint: true })
  if (!folder.isDirectory()) throw new Error("Missing checkout")
  return [folder.dev, folder.ino, folder.birthtimeNs]
}

export function chatMembership(expected, navigation) {
  if (expected?.botAgent && record(navigation) && directory(expected.root))
    return agentMembership(expected, navigation, checkoutLocation)
  if (!validRoute(expected) || !record(navigation)) return undefined

  const project = byId(navigation.projects, expected.projectId)
  const checkout = byId(navigation.checkouts, expected.checkout)
  if (!localCheckout(expected, project, checkout, navigation.checkouts)) return undefined
  if (!openWorkspace(expected, navigation.workspaces)) return undefined

  const pane = byId(navigation.panes, expected.pane)
  if (!openPane(expected, pane, navigation.panes)) return undefined

  const summary = byId(navigation.sessions, expected.id)
  if (
    !owned(expected, summary) ||
    summary.createdAt !== expected.createdAt ||
    summary.workspaceId !== expected.workspaceId
  )
    return undefined
  return { project, checkout, pane, summary }
}

export function promptDestination(route, navigation, page) {
  return destination(withWorkspaceAgent(route, navigation, page), navigation, page)
}

export function destination(expected, navigation, detail) {
  const membership = chatMembership(expected, navigation)
  if (!membership) return undefined
  const { project, checkout, pane, summary } = membership
  const configuration = settledConfiguration(expected, membership, detail)
  if (!configuration || agentStatus(summary, detail.session, navigation.sessions) !== "current")
    return undefined
  const { session } = detail
  return {
    sessionId: session.id,
    ...(session.forkedFromAgentId && { forkedFrom: session.forkedFromAgentId }),
    projectCreated: project.createdAt,
    paneCreated: pane?.createdAt,
    ...(expected.botAgent && { agentOwner: expected.botAgent }),
    ...(expected.workspaceAgent && { agentOwner: expected.workspaceAgent }),
    worktreeId: checkout.worktreeId ?? null,
    worktreeName: checkout.worktreeName ?? null,
    agentSessionId: session.agentSessionId,
    harnessId: session.harnessId,
    configuration
  }
}

export function waitingForAgent(expected, membership, navigation, detail) {
  if (membership?.summary.agentSessionId !== "") return false
  if (!settledConfiguration(expected, membership, detail)) return false
  return agentStatus(membership.summary, detail.session, navigation.sessions) === "connecting"
}

function settledConfiguration(expected, { checkout, summary }, detail) {
  if (!record(detail) || !readyChat(expected, checkout, summary)) return undefined
  if (!readyChat(expected, checkout, detail.session) || !settled(detail)) return undefined
  if (!consistentFork(summary, detail.session)) return undefined
  if (detail.items.at(-1).origin === "fork" && !userFork(summary)) return undefined
  return currentConfiguration(summary, detail.session, detail.stateUpdates)
}

export function consistentFork(summary, session) {
  const { forkedFromAgentId: parent, forkedFromAgentMachineId: machine } = session
  if (summary.forkedFromAgentId !== parent || summary.forkedFromAgentMachineId !== machine)
    return false
  return (parent == null && machine == null) || (userFork(session) && userFork(summary))
}

export function accepted(receipt, sessionId, messageId) {
  if (!record(receipt) || receipt.accepted !== true) return false
  if (!validId(sessionId) || receipt.sessionId !== sessionId) return false
  if (!validId(messageId) || receipt.queueItemId !== messageId) return false
  if (receipt.steerDeclined === true) return receipt.delivered === "queued"
  if (!off(receipt.steerDeclined)) return false
  return ["sent", "queued", "steered"].includes(receipt.delivered)
}

function token(value) {
  return typeof value === "string" && value.length <= 256 && /^[^\s\p{Cc}]+$/u.test(value)
}

function directory(path) {
  return (
    typeof path === "string" &&
    posix.isAbsolute(path) &&
    !path.endsWith("/") &&
    !/\p{Cc}/u.test(path) &&
    posix.normalize(path) === path
  )
}

function validRoute(route) {
  if (!record(route)) return false
  const { id, serverId, projectId, workspaceId, pane, checkout } = route
  const ids = [id, serverId, projectId, workspaceId, pane, checkout]
  const created = [route.createdAt, route.workspaceCreated, route.checkoutCreated]
  return ids.every(validId) && created.every(token) && directory(route.root)
}

function sameId(value, id) {
  return typeof value === "string" && value.toLowerCase() === id.toLowerCase()
}

function only(rows, matches) {
  if (!Array.isArray(rows)) return undefined
  let result
  for (const row of rows) {
    if (!matches(row)) continue
    if (result !== undefined) return undefined
    result = row
  }
  return result
}

function byId(rows, id) {
  const row = only(rows, (candidate) => sameId(candidate?.id, id))
  return row?.id === id ? row : undefined
}

function ordinary(row) {
  if (!record(row) || !token(row.createdAt) || !available(row)) return false
  if (!off(row.isArchived) || row.archivedAt != null || !off(row.isBot)) return false
  if (row.labels === undefined) return true
  return record(row.labels) && !Object.keys(row.labels).some((key) => sandboxLabels.has(key))
}

function owned(route, row) {
  return ordinary(row) && row.projectId === route.projectId && row.serverId === route.serverId
}

function localCheckout(route, project, checkout, checkouts) {
  return ordinary(project) && checkoutLocation(route, project, checkout, checkouts)
}

function checkoutLocation(route, project, checkout, checkouts) {
  if (!owned(route, checkout)) return false
  if (checkout.createdAt !== route.checkoutCreated || checkout.retiredAt != null) return false
  if (checkout.path !== route.root) return false
  if (only(checkouts, (row) => samePlace(row, checkout)) !== checkout) return false

  const local = only(project.locations, (row) => row?.serverId === route.serverId)
  if (local?.projectId !== project.id || !directory(local.folderPath)) return false
  if (checkout.worktreeName == null) {
    return checkout.worktreeId == null && local.folderPath === route.root
  }
  return (
    validId(checkout.worktreeId) &&
    checkout.worktreeName === posix.basename(route.root) &&
    local.folderPath !== route.root
  )
}

function samePlace(row, checkout) {
  if (row?.serverId !== checkout.serverId || row.retiredAt != null) return false
  if (row.path === checkout.path) return true
  if (checkout.worktreeName == null) return false
  if (row.worktreeId === checkout.worktreeId) return true
  return row.projectId === checkout.projectId && row.worktreeName === checkout.worktreeName
}

function openWorkspace(route, workspaces) {
  const workspace = byId(workspaces, route.workspaceId)
  if (!owned(route, workspace) || workspace.isArchived !== false) return false
  if (workspace.createdAt !== route.workspaceCreated) return false
  const alsoOwnsChat = (row) => row !== workspace && sameId(row?.mainSessionId, route.id)
  if (workspaces.some(alsoOwnsChat)) return false

  if (workspace.defaultCheckoutId == null || workspace.rootDirectory == null) return true
  const usesDefault = workspace.defaultCheckoutId === route.checkout
  return usesDefault === (workspace.rootDirectory === route.root)
}

function openPane(route, pane, panes) {
  if (!ordinary(pane) || pane.workspaceId !== route.workspaceId) return false
  if (pane.providerId !== "codevisor" || pane.paneType !== "chat") return false
  if (pane.resourceKind !== "session" || pane.resourceId !== route.id) return false
  if (pane.resourceServerId != null && pane.resourceServerId !== route.serverId) return false
  if (pane.checkoutId != null && pane.checkoutId !== route.checkout) return false

  const pointsHere = (row) => row?.resourceKind === "session" && sameId(row.resourceId, route.id)
  return only(panes, pointsHere) === pane
}

function readyChat(route, checkout, chat) {
  return activeChat(route, checkout, chat) && chat.latestBotMessage == null && idle(chat)
}

export function directChat(route, checkout, chat) {
  if (!owned(route, chat) || chat.workspaceId !== route.workspaceId) return false
  if (chat.id !== route.id || chat.createdAt !== route.createdAt) return false
  if (chat.cwd !== route.root || chat.checkoutId !== checkout.id) return false
  if (chat.worktreeName !== checkout.worktreeName || chat.origin !== "codevisor") return false
  if (route.botAgent) return agentDetail(route, chat)
  if (route.workspaceAgent) return workspaceAgentDetail(route, chat)
  if (chat.createdBy != null && chat.createdBy !== "user") return false
  if (chat.createdByAgentId != null || chat.createdByAgentMachineId != null) return false
  return off(chat.isDetached)
}

export function activeChat(route, checkout, chat) {
  return configuredChat(route, checkout, chat) && unblocked(chat)
}

function configuredChat(route, checkout, chat) {
  if (!directChat(route, checkout, chat)) return false
  const unavailable = chat.unavailableConfigSelections
  return unavailable === undefined || (record(unavailable) && Object.keys(unavailable).length === 0)
}

function idle(chat) {
  return (
    ["idle", "unread"].includes(chat.sidebarState) &&
    chat.workingStartedAt == null &&
    off(chat.talkingToAgent) &&
    off(chat.hasUnreadError) &&
    chat.lastTurnFailure == null
  )
}

export function unblocked(state) {
  return (
    off(state.actionRequired) &&
    state.actionRequiredKind == null &&
    state.pendingQuestion == null &&
    off(state.pendingPlanApproval) &&
    state.updateGate == null &&
    state.autoResume == null
  )
}

export function agentStatus(summary, session, sessions) {
  const { harnessId, harnessAccountId, agentSessionId } = session
  if (!builtInHarness(harnessId) || summary.harnessId !== harnessId) return undefined
  if (harnessAccountId !== undefined && !validId(harnessAccountId)) return undefined
  if (summary.harnessAccountId !== harnessAccountId || !validId(agentSessionId)) return undefined
  const usesAgent = (row) =>
    row?.serverId === session.serverId && row.agentSessionId === agentSessionId
  if (summary.agentSessionId === "" && !sessions.some(usesAgent)) return "connecting"
  if (only(sessions, usesAgent) === summary) return "current"
  return undefined
}

function settled(detail) {
  return unblocked(detail) && settledWork(detail)
}

export function settledWork(detail) {
  return noPendingWork(detail) && settledTranscript(detail)
}

export function noPendingWork(detail) {
  if (!available(detail) || detail.hasNewer !== false) return false
  if (!Array.isArray(detail.promptQueue) || detail.promptQueue.length) return false
  if (detail.goal != null && !finishedGoal(detail.goal)) return false
  if (!all(detail.backgroundTasks, finishedTask)) return false
  if (!Array.isArray(detail.setupActivities)) return false
  return detail.setupActivities.every(finishedSetup)
}

function all(rows, predicate) {
  return rows === undefined || (Array.isArray(rows) && rows.every(predicate))
}

export function finishedGoal(goal) {
  return goal.status === "complete" && goal.activity == null
}

export function finishedTask(task) {
  return ["completed", "failed", "cancelled", "stopped", "killed"].includes(task?.status)
}

export function finishedSetup(activity) {
  const local = ["project.setup", "worktree.setup"].includes(activity?.kind)
  return local && activity.state === "completed"
}

export function currentConfiguration(summary, session, updates) {
  if (!Array.isArray(updates)) return undefined
  if (!updates.every((row) => validSessionUpdate(row, session))) return undefined

  const latest = updates.findLast((row) => row.sessionUpdate === "config_option_update")
  const mode = updates.findLast((row) => row.sessionUpdate === "current_mode_update")
  if (mode && !validId(mode.currentModeId)) return undefined

  const fields = selectedFields(latest?.configOptions)
  const savedSpeed = session.configSelections?.speed
  if (
    fields &&
    session.harnessId === "codex" &&
    ["standard", "fast"].includes(savedSpeed) &&
    !fields.some((field) => field.role === "speed")
  ) {
    fields.push({ id: "speed", current: savedSpeed, role: "inactive_speed" })
  }
  if (!fields || !savedChoicesMatch(fields, summary.configSelections, session.configSelections))
    return undefined

  const selectedMode = fields.find((field) => field.role === "mode")
  if (mode && selectedMode && selectedMode.current !== mode.currentModeId) return undefined

  return configurationFingerprint(session, fields, mode?.currentModeId)
}

function validSessionUpdate(row, session) {
  if (!knownUpdates.has(row?.sessionUpdate) || !available(row) || row.status !== undefined)
    return false
  if (row.sessionId !== undefined && row.sessionId !== session.id) return false
  const keys = ["serverId", "harnessId", "harnessAccountId", "agentSessionId"]
  return keys.every((key) => row[key] === undefined || row[key] === session[key])
}

function configurationFingerprint(session, fields, mode) {
  const saved = session.configSelections ?? {}
  const ordered = fields.toSorted((a, b) => (a.id < b.id ? -1 : 1))
  const choices = ordered.map(({ id, role, current }) => {
    return [id, role, current, Object.hasOwn(saved, id)]
  })
  const binding = [session.harnessAccountId ?? null, mode ?? null, choices]
  return createHash("sha256").update(JSON.stringify(binding)).digest("hex")
}

function selectedFields(options) {
  if (!Array.isArray(options) || !options.every(validOption)) return undefined
  const fields = selectFields(options).filter(({ role }) => role !== "parameter")
  for (const { field, current, speed } of availableParameters(options)) {
    fields.push({ id: field, current, role: speed ? "speed" : "model_config" })
  }
  if (fields.length !== options.length || fields.some(({ current }) => !current)) return undefined

  const roles = fields.map(({ role }) => role).filter((role) => role !== "model_config")
  if (!roles.includes("model") || new Set(roles).size !== roles.length) return undefined
  return fields
}

function validOption(option) {
  if (!record(option) || !visibleOption(option) || !offered(option)) return false
  const expected = categories.get(option.id)
  if (expected) return option.category === undefined || option.category === expected
  return knownCategories.has(option.category)
}

function visibleOption(option) {
  if (option.status !== undefined || option.state !== undefined) return false
  if (typeof option.name !== "string" || !available(option) || !off(option.hidden)) return false
  return option.visible === undefined || option.visible === true
}

function offered({ currentValue, options }) {
  if (!Array.isArray(options)) return false
  let choices = options
  if (options[0]?.group != null) {
    if (!options.every(choiceGroup)) return false
    choices = options.flatMap((group) => group.options)
  }
  if (!choices.every(simpleChoice)) return false
  const selected = only(choices, (choice) => choice.value === currentValue)
  return selected !== undefined && visibleOption(selected)
}

function choiceGroup(group) {
  if (!token(group?.group) || !visibleOption(group)) return false
  return group.value === undefined && Array.isArray(group.options)
}

function simpleChoice(choice) {
  if (typeof choice?.value !== "string" || typeof choice.name !== "string") return false
  return choice.group === undefined && choice.options === undefined
}

function savedChoicesMatch(fields, saved, current) {
  if (saved === undefined) return current === undefined
  if (!record(saved) || !isDeepStrictEqual(saved, current)) return false
  return Object.entries(saved).every(([id, value]) =>
    fields.some((field) => field.id === id && field.current === value)
  )
}

const sandboxLabels = new Set([
  "codevisor-sandbox",
  "codevisor-sandbox-restore",
  "codevisor-restored-agent-session"
])
const knownUpdates = new Set([
  "config_option_update",
  "current_mode_update",
  "available_commands_update"
])
const categories = new Map([
  ["model", "model"],
  ["mode", "mode"],
  ["speed", "speed"],
  ["effort", "thought_level"],
  ["thought_level", "thought_level"],
  ["reasoning_effort", "thought_level"],
  ["reasoning", "thought_level"]
])
const knownCategories = new Set([...categories.values(), "model_config"])

export function botDestination(owner, listing, detail) {
  if (detail !== undefined && (!record(detail) || !unblocked(detail))) return undefined
  return botTarget(owner, listing, detail, activeChat)
}

export function botQuestionDestination(owner, listing, detail) {
  if (!record(detail) || !record(detail.pendingQuestion)) return undefined
  return botTarget(owner, listing, detail, configuredChat)
}

function botTarget(owner, { bots, navigation }, detail, eligible) {
  if (owner.state !== "active") return undefined
  const { projects, workspaces, sessions, checkouts, panes } = navigation
  const bot = byId(bots, owner.id)
  const project = byId(projects, owner.project)
  const workspace = byId(workspaces, owner.workspace)
  const summary = byId(sessions, owner.session)
  if (!bot || !project || !workspace || !summary || !validId(summary.checkoutId)) return undefined
  const checkout = byId(checkouts, summary.checkoutId)
  const pane = only(
    panes,
    (row) => row?.resourceKind === "session" && sameId(row.resourceId, owner.session)
  )
  const route = {
    id: owner.session,
    createdAt: owner.sessionCreated,
    serverId: owner.server,
    projectId: owner.project,
    workspaceId: owner.workspace,
    workspaceCreated: owner.workspaceCreated,
    pane: pane?.id,
    checkout: summary.checkoutId,
    checkoutCreated: checkout?.createdAt,
    root: bot.rootPath
  }
  if (!validRoute(route) || !available(bot) || project.isBot !== true || !available(project))
    return undefined
  if (
    !openWorkspace(route, workspaces) ||
    workspace.defaultCheckoutId !== route.checkout ||
    workspace.rootDirectory !== route.root
  )
    return undefined
  if (!checkoutLocation(route, project, checkout, checkouts) || checkout.worktreeId != null)
    return undefined
  if (
    byId(panes, route.pane) !== pane ||
    !openPane(route, pane, panes) ||
    pane.checkoutId !== route.checkout
  )
    return undefined
  if (detail !== undefined && (!available(detail) || !off(detail.hasNewer))) return undefined
  const session = detail === undefined ? summary : detail.session
  if (!eligible(route, checkout, summary) || !eligible(route, checkout, session)) return undefined
  if (agentStatus(summary, session, sessions) !== "current") return undefined
  if (!isDeepStrictEqual(summary.configSelections, session.configSelections)) return undefined
  const settings = session.configSelections ?? {}
  if (!record(settings) || !Object.values(settings).every(token)) return undefined
  return {
    route,
    paneCreated: pane.createdAt,
    agent: session.agentSessionId,
    harness: session.harnessId,
    account: session.harnessAccountId,
    settings: { ...settings }
  }
}
