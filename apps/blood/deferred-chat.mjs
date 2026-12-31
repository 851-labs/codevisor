import { isDeepStrictEqual } from "node:util"

import { record } from "./capability-fields.mjs"
import { savedOptions } from "./conversation-model.mjs"
import { builtInHarness, chatMembership } from "./delivery-rules.mjs"
import {
  completedSetup,
  emptyList,
  emptyMap,
  emptyTranscript,
  off,
  initialSession
} from "./initial-chat.mjs"
import { validId } from "./records.mjs"

export function deferredChat(route, navigation, page) {
  const offered = destination(route, navigation, page)
  if (!offered) return undefined

  let navigationCursor = navigation.eventCursor
  let sessionCursor = page.eventCursor
  return function verify(listing, detail, queue) {
    if (!emptyList(queue)) throw new Error("Deferred prompt queue unavailable or occupied")
    const current = destination(route, listing, detail)
    if (!isDeepStrictEqual(current, offered)) throw new Error("Deferred chat changed")

    const stale = listing.eventCursor < navigationCursor || detail.eventCursor < sessionCursor
    if (stale) throw new Error("Stale deferred chat snapshot")
    navigationCursor = listing.eventCursor
    sessionCursor = detail.eventCursor
  }
}

function destination(route, navigation, page) {
  if (route?.botAgent || page?.session?.agentSessionId !== "") return undefined
  if (!completeNavigation(navigation) || !snapshot(page)) return undefined

  const membership = chatMembership(route, navigation)
  if (!membership || !isDeepStrictEqual(membership.summary, page.session)) return undefined
  const { project, checkout, pane, summary } = membership
  if (!newSession(summary, checkout) || !ordinary(page) || !emptyTranscript(page)) return undefined

  const workspace = navigation.workspaces.find((row) => row.id === route.workspaceId)
  const location = localLocation(project, checkout, navigation.projects)
  if (!location || !ownsChat(workspace, pane, checkout)) return undefined
  const main = mainSession(workspace, navigation.sessions)
  if (!main || !setupReady(page, checkout, location)) return undefined

  return {
    owner: { ...route },
    projectCreated: project.createdAt,
    scratch: project.isScratch === true,
    location: location.id,
    registered: location.createdAt,
    folder: location.folderPath,
    mainSession: main.id,
    mainCreated: main.createdAt,
    paneCreated: pane.createdAt,
    resourceServer: pane.resourceServerId,
    worktreeId: checkout.worktreeId,
    worktreeName: checkout.worktreeName,
    harness: summary.harnessId,
    account: summary.harnessAccountId,
    creator: summary.createdBy,
    selections: { ...summary.configSelections }
  }
}

function listed(rows) {
  return Array.isArray(rows) && rows.every((row) => record(row) && token(row.id))
}

function completeNavigation(navigation) {
  if (!snapshot(navigation) || navigation.deleted !== undefined) return false
  const { projects, workspaces, sessions, panes, checkouts } = navigation
  return [projects, workspaces, sessions, panes, checkouts].every(listed)
}

function sameId(value, id) {
  return typeof value === "string" && value.toLowerCase() === id.toLowerCase()
}

function localLocation(project, checkout, projects) {
  if (!ordinary(project) || !ordinary(checkout)) return undefined
  const location = project.locations.find((row) => row?.serverId === checkout.serverId)
  if (!ordinary(location) || !validId(location.id) || !token(location.createdAt)) return undefined
  const managed = checkout.worktreeId !== undefined
  if (managed && (project.isScratch || location.isGitRepository === false)) return undefined

  for (const candidate of projects) {
    if (!Array.isArray(candidate.locations)) return undefined
    if (candidate.locations.some((row) => conflicts(row, location, checkout))) return undefined
  }
  return location
}

function conflicts(row, location, checkout) {
  if (row === location) return false
  if (!validId(row?.serverId) || sameId(row.id, location.id)) return true
  if (!sameId(row.serverId, checkout.serverId)) return false
  if (sameId(row.projectId, checkout.projectId)) return true
  return row.folderPath === location.folderPath || row.folderPath === checkout.path
}

function mainSession(workspace, sessions) {
  if (!validId(workspace.mainSessionId)) return undefined
  const matches = sessions.filter((row) => sameId(row.id, workspace.mainSessionId))
  if (matches.length !== 1) return undefined
  const [main] = matches
  if (main.id !== workspace.mainSessionId || main.workspaceId !== workspace.id) return undefined
  if (main.serverId !== workspace.serverId || main.projectId !== workspace.projectId)
    return undefined
  if (!ordinary(main) || !token(main.createdAt)) return undefined
  return main
}

function ownsChat(workspace, pane, checkout) {
  return (
    ordinary(workspace) &&
    workspace.defaultCheckoutId === checkout.id &&
    workspace.rootDirectory === checkout.path &&
    ordinary(pane) &&
    pane.checkoutId === checkout.id &&
    pane.metadata === undefined &&
    pane.terminalActivity === undefined &&
    pane.liveTitle === undefined
  )
}

function ordinary(row) {
  return (
    record(row) &&
    (row.enabled === undefined || row.enabled === true) &&
    off(row.disabled) &&
    off(row.blocked) &&
    off(row.isArchived) &&
    row.archivedAt === undefined &&
    row.deletedAt === undefined &&
    row.retiredAt === undefined &&
    off(row.isBot) &&
    off(row.isRunner) &&
    off(row.isSandbox) &&
    emptyMap(row.labels)
  )
}

function setupReady(page, checkout, location) {
  const plan = {
    session: page.session.id,
    server: checkout.serverId,
    project: checkout.projectId,
    path: checkout.path,
    source: location.folderPath
  }
  if (checkout.worktreeId) {
    plan.worktree = { id: checkout.worktreeId, name: checkout.worktreeName, path: checkout.path }
  }
  return completedSetup(plan, page.setupActivities)
}

function newSession(session, checkout) {
  if (!ordinary(session) || session.origin !== "codevisor") return false
  if (session.checkoutId !== checkout.id || session.cwd !== checkout.path) return false
  if (session.worktreeId !== undefined) return false
  if (session.worktreeName !== checkout.worktreeName) return false
  if (!Object.hasOwn(session, "agentSessionId") || session.agentSessionId !== "") return false
  if (!builtInHarness(session.harnessId)) return false
  if (session.harnessAccountId !== undefined && !validId(session.harnessAccountId)) return false
  if (session.createdBy !== undefined && session.createdBy !== "user") return false
  if (session.sidebarStateChangedAt !== undefined && !token(session.sidebarStateChangedAt))
    return false
  return initialSession(session) && savedSelections(session)
}

const effortIds = new Set(["effort", "thought_level", "reasoning", "reasoning_effort"])

function savedSelections(session) {
  const selections = session.configSelections
  if (emptyMap(selections)) return true
  if (!record(selections)) return false
  const { model, effort } = savedOptions(session)
  if (!model) return false
  const fields = Object.keys(selections)
  const levels = fields.filter((field) => effortIds.has(field))
  if (levels.length && (!effort || levels.length > 1)) return false
  if (Object.hasOwn(selections, "speed") && !["standard", "fast"].includes(selections.speed))
    return false
  return fields.every((field) => field === "model" || field === "speed" || effortIds.has(field))
}

function snapshot(value) {
  return record(value) && Number.isSafeInteger(value.eventCursor) && value.eventCursor >= 0
}

function token(value) {
  return typeof value === "string" && value.length <= 256 && /^[^\s\p{C}]+$/u.test(value)
}
