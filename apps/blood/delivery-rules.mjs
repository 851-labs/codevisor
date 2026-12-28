import { createHash } from "node:crypto"
import { realpathSync, statSync } from "node:fs"
import { posix } from "node:path"
import { isDeepStrictEqual } from "node:util"

import { validId } from "./records.mjs"

export function checkoutIdentity(path) {
  if (realpathSync.native(path) !== path) throw new Error("Checkout moved")
  const folder = statSync(path, { bigint: true })
  if (!folder.isDirectory()) throw new Error("Missing checkout")
  return [folder.dev, folder.ino, folder.birthtimeNs]
}

export function chatMembership(expected, navigation) {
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

export function destination(expected, navigation, detail) {
  const membership = chatMembership(expected, navigation)
  if (!membership || !record(detail)) return undefined
  const { project, checkout, pane, summary } = membership
  const session = detail.session
  if (!readyChat(expected, checkout, summary)) return undefined
  if (!readyChat(expected, checkout, session)) return undefined
  if (!sameAgent(summary, session, navigation.sessions)) return undefined
  if (!settled(detail)) return undefined

  const configuration = currentConfiguration(summary, session, detail.stateUpdates)
  if (!configuration) return undefined

  return {
    sessionId: session.id,
    projectCreated: project.createdAt,
    paneCreated: pane.createdAt,
    worktreeId: checkout.worktreeId ?? null,
    worktreeName: checkout.worktreeName ?? null,
    agentSessionId: session.agentSessionId,
    harnessId: session.harnessId,
    configuration
  }
}

export function accepted(receipt, sessionId, messageId) {
  if (!record(receipt) || receipt.accepted !== true) return false
  if (!validId(sessionId) || receipt.sessionId !== sessionId) return false
  if (!validId(messageId) || receipt.queueItemId !== messageId) return false
  if (receipt.steerDeclined === true) return receipt.delivered === "queued"
  if (!off(receipt.steerDeclined)) return false
  return ["sent", "queued", "steered"].includes(receipt.delivered)
}

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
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

function off(flag) {
  return flag === undefined || flag === false
}

function available(row) {
  if (row.enabled !== undefined && row.enabled !== true) return false
  return off(row.disabled) && off(row.blocked)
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

function activeChat(route, checkout, chat) {
  if (!owned(route, chat) || chat.workspaceId !== route.workspaceId) return false
  if (chat.id !== route.id || chat.createdAt !== route.createdAt) return false
  if (chat.cwd !== route.root || chat.checkoutId !== checkout.id) return false
  if (chat.worktreeName !== checkout.worktreeName || chat.origin !== "codevisor") return false
  if (chat.createdBy != null && chat.createdBy !== "user") return false
  if (chat.createdByAgentId != null || chat.createdByAgentMachineId != null) return false
  if (!off(chat.isDetached) || !unblocked(chat)) return false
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

function unblocked(state) {
  return (
    off(state.actionRequired) &&
    state.actionRequiredKind == null &&
    state.pendingQuestion == null &&
    off(state.pendingPlanApproval) &&
    state.updateGate == null &&
    state.autoResume == null
  )
}

function sameAgent(summary, session, sessions) {
  const { harnessId, harnessAccountId, agentSessionId } = session
  if (!builtInHarnesses.has(harnessId) || summary.harnessId !== harnessId) return false
  if (harnessAccountId !== undefined && !validId(harnessAccountId)) return false
  if (summary.harnessAccountId !== harnessAccountId) return false
  if (!validId(agentSessionId) || summary.agentSessionId !== agentSessionId) return false
  const usesAgent = (row) =>
    row?.serverId === session.serverId && row.agentSessionId === agentSessionId
  return only(sessions, usesAgent) === summary
}

function settled(detail) {
  if (!available(detail) || !unblocked(detail) || !off(detail.hasNewer)) return false
  if (!Array.isArray(detail.promptQueue) || detail.promptQueue.length) return false
  if (detail.goal != null && !finishedGoal(detail.goal)) return false
  if (!all(detail.backgroundTasks, finishedTask)) return false
  if (!all(detail.setupActivities, finishedSetup)) return false

  const { items, conversation } = detail
  if (!Array.isArray(items) || !Array.isArray(conversation)) return false
  if (items.length !== conversation.length) return false
  if (!items.every((item, i) => settledItem(item, conversation[i], detail.session.id))) return false
  return finalAnswer(items.at(-1))
}

function all(rows, predicate) {
  return rows === undefined || (Array.isArray(rows) && rows.every(predicate))
}

function finishedGoal(goal) {
  return goal.status === "complete" && goal.activity == null
}

function finishedTask(task) {
  return ["completed", "failed", "cancelled", "stopped", "killed"].includes(task?.status)
}

function finishedSetup(activity) {
  const local = ["project.setup", "worktree.setup"].includes(activity?.kind)
  return local && activity.state === "completed"
}

function resolved(answer) {
  return ["answered", "cancelled", "autoResolved", "replied"].includes(answer?.outcome)
}

function settledItem(item, message, sessionId) {
  if (item?.sessionId !== sessionId || !record(message)) return false
  if (message.sessionId != null && message.sessionId !== sessionId) return false
  if (!validId(item.id) || item.id !== message.id) return false
  if (!["user", "assistant"].includes(item.role) || item.role !== message.role) return false
  if (typeof item.text !== "string" || item.text !== message.text) return false
  if (item.isGenerating !== false || message.isGenerating !== false) return false
  if (item.compaction === "started" || !all(item.setupRequests, resolved)) return false
  if (!all(item.interactions, (interaction) => resolved(interaction?.answer))) return false
  return all(item.pluginSetups, (setup) => setup?.state === "connected")
}

function finalAnswer(item) {
  return (
    item?.role === "assistant" &&
    item.origin == null &&
    item.compaction == null &&
    item.stopKind == null &&
    (item.phase == null || item.phase === "final") &&
    item.text.trim().length > 0
  )
}

function currentConfiguration(summary, session, updates) {
  if (!Array.isArray(updates)) return undefined
  if (!updates.every((row) => knownUpdates.has(row?.sessionUpdate))) return undefined

  const latest = updates.findLast((row) => row.sessionUpdate === "config_option_update")
  const mode = updates.findLast((row) => row.sessionUpdate === "current_mode_update")
  if (mode && !validId(mode.currentModeId)) return undefined

  const fields = selectedFields(latest?.configOptions)
  if (!fields) return undefined
  const matches = savedChoicesMatch(fields, summary.configSelections, session.configSelections)
  if (!matches) return undefined

  const selectedMode = fields.get("mode")
  if (mode && selectedMode && selectedMode.currentValue !== mode.currentModeId) return undefined

  return configurationFingerprint(session, fields, mode?.currentModeId)
}

function configurationFingerprint(session, fields, mode) {
  const choices = []
  for (const category of [...fields.keys()].toSorted((a, b) => a.localeCompare(b, "en"))) {
    const { id, currentValue } = fields.get(category)
    choices.push([id, currentValue, Object.hasOwn(session.configSelections ?? {}, id)])
  }
  const binding = [session.harnessAccountId ?? null, mode ?? null, choices]
  return createHash("sha256").update(JSON.stringify(binding)).digest("hex")
}

function selectedFields(options) {
  if (!Array.isArray(options)) return undefined
  const fields = new Map()
  for (const option of options) {
    const category = categories.get(option?.id)
    if (!category || fields.has(category) || !available(option)) return undefined
    if (option.category != null && option.category !== category) return undefined
    if (!token(option.currentValue) || !offered(option)) return undefined
    fields.set(category, option)
  }
  return fields.has("model") ? fields : undefined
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
  return selected !== undefined && available(selected)
}

function choiceGroup(group) {
  if (!token(group?.group) || !available(group)) return false
  return group.value === undefined && Array.isArray(group.options)
}

function simpleChoice(choice) {
  if (typeof choice?.value !== "string") return false
  return choice.group === undefined && choice.options === undefined
}

function savedChoicesMatch(fields, saved = {}, current = {}) {
  if (!record(saved) || !record(current)) return false
  if (Object.keys(saved).length !== Object.keys(current).length) return false
  return Object.entries(saved).every(([id, value]) => {
    const field = fields.get(categories.get(id))
    return field?.id === id && field.currentValue === value && current[id] === value
  })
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
  ["effort", "thought_level"],
  ["thought_level", "thought_level"],
  ["reasoning_effort", "thought_level"],
  ["reasoning", "thought_level"],
  ["mode", "mode"],
  ["speed", "speed"]
])

const builtInHarnesses = new Set([
  "amp",
  "antigravity",
  "auggie",
  "autohand",
  "blackbox",
  "claude-code",
  "cline",
  "codebuddy-code",
  "codex",
  "construct",
  "cortex-code",
  "cursor",
  "devin",
  "dimcode",
  "dirac",
  "factory-droid",
  "gemini",
  "github-copilot",
  "github-copilot-cli",
  "glm-acp-agent",
  "goose",
  "grok-build",
  "harn",
  "junie",
  "kilo",
  "kimchi",
  "kimi",
  "kiro",
  "minimax-code",
  "mistral-vibe",
  "muse-code",
  "nova",
  "opencode",
  "openhands",
  "pi",
  "poolside",
  "qwen-code",
  "sigit",
  "stakpak",
  "vtcode"
])

export function botDestination(owner, { bots, navigation }, detail) {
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
  if (
    detail !== undefined &&
    (!record(detail) || !available(detail) || !unblocked(detail) || !off(detail.hasNewer))
  )
    return undefined
  const session = detail === undefined ? summary : detail.session
  if (!activeChat(route, checkout, summary) || !activeChat(route, checkout, session))
    return undefined
  if (!sameAgent(summary, session, sessions)) return undefined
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
