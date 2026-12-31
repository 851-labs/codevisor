import { record } from "./capability-fields.mjs"

export function initialSession(session, initialized = false) {
  const { latestAttentionSequence, lastSeenAttentionSequence, unreadCount } = session
  const attention = [latestAttentionSequence, lastSeenAttentionSequence, unreadCount]
  return (
    (initialized ? nonempty(session.agentSessionId) : session.agentSessionId === "") &&
    session.sidebarState === "idle" &&
    session.hasUnreadError === false &&
    session.actionRequired === false &&
    session.pendingPlanApproval === false &&
    attention.every((value) => value === undefined || value === 0) &&
    (session.updatedAt === undefined || (initialized && nonempty(session.updatedAt))) &&
    session.createdByAgentId === undefined &&
    session.createdByAgentMachineId === undefined &&
    session.forkedFromAgentId === undefined &&
    session.forkedFromAgentMachineId === undefined &&
    session.latestBotMessage === undefined &&
    session.workingStartedAt === undefined &&
    session.lastTurnFailure === undefined &&
    off(session.talkingToAgent) &&
    off(session.isDetached) &&
    emptyMap(session.unavailableConfigSelections) &&
    unblocked(session)
  )
}

export function emptyTranscript(page, initialized = false) {
  const { items, conversation, promptQueue, stateUpdates, backgroundTasks } = page
  const lists = [items, conversation, promptQueue, backgroundTasks]
  if (!Array.isArray(stateUpdates)) return false
  if (!initialized && (stateUpdates.length || page.skills !== undefined)) return false
  return lists.every(emptyList) && initialPage(page) && unblocked(page)
}

function initialPage(page) {
  return (
    page.hasMore === false &&
    page.hasNewer === false &&
    page.pendingPlanApproval === false &&
    page.nextBefore === undefined &&
    page.nextAfter === undefined &&
    page.sessionPlan === undefined &&
    page.goal === undefined
  )
}

export function completedSetup(plan, activities) {
  if (!Array.isArray(activities)) return false
  const seen = new Set()
  let worktree
  for (const setup of activities) {
    if (!record(setup) || !nonempty(setup.kind) || !nonempty(setup.subjectId)) return false
    if (!matchesSetupReferences(setup, plan.server)) return false
    const key = setup.kind + ":" + setup.subjectId
    if (seen.has(key)) return false
    if (setup.state !== "completed" || setup.projectId !== plan.project) return false
    if (!matchesSetup(plan, setup)) return false
    if (setup.kind === "worktree.setup") {
      if (worktree && (worktree.name !== setup.name || worktree.branch !== setup.branch))
        return false
      worktree = setup
    }
    seen.add(key)
  }
  return !worktree || seen.has("worktree.setup:" + plan.worktree.id)
}

function matchesSetup({ project, session, source, path, worktree, side }, setup) {
  if (setup.kind === "worktree.setup") {
    if (!worktree || setup.worktreeId !== worktree.id) return false
    if (setup.subjectId !== worktree.id && setup.subjectId !== session) return false
    return matchesWorktreeSetup(setup, worktree, side)
  }
  return (
    matchesProjectSetup(setup, project, worktree ? source : path) &&
    setup.worktreeId === undefined &&
    setup.worktreeName === undefined
  )
}

function matchesWorktreeSetup(setup, worktree, side) {
  if (side) {
    return (
      nonempty(setup.name) &&
      nonempty(setup.branch) &&
      (setup.worktreeName === undefined || setup.worktreeName === setup.name)
    )
  }
  return (
    setup.name === worktree.name &&
    nonempty(setup.branch) &&
    (worktree.branch === undefined || setup.branch === worktree.branch) &&
    (setup.worktreeName === undefined || setup.worktreeName === worktree.name) &&
    (setup.path === undefined || setup.path === worktree.path) &&
    (setup.folderPath === undefined || setup.folderPath === worktree.path)
  )
}

function matchesProjectSetup(setup, project, folder) {
  return (
    setup.kind === "project.setup" && setup.subjectId === project && setup.folderPath === folder
  )
}

function matchesSetupReferences({ id, kind, subjectId, resource, serverId }, server) {
  if (serverId !== undefined && serverId !== server) return false
  if (id !== undefined && id !== `${kind}:${subjectId}`) return false
  if (resource === undefined) return true
  return resource?.itemId === `setup:${subjectId}` && resource.entryKey === kind
}

function unblocked(state) {
  return (
    off(state.actionRequired) &&
    state.actionRequiredKind === undefined &&
    state.pendingQuestion === undefined &&
    state.updateGate === undefined &&
    state.autoResume === undefined &&
    emptyMap(state.usage)
  )
}

export function available(row) {
  if (row.enabled !== undefined && row.enabled !== true) return false
  return off(row.disabled) && off(row.blocked)
}

export function off(value) {
  return value === undefined || value === false
}

export function emptyMap(value) {
  return value === undefined || (record(value) && Object.keys(value).length === 0)
}

export function emptyList(value) {
  return Array.isArray(value) && value.length === 0
}

export function nonempty(value) {
  return typeof value === "string" && value.trim() !== "" && !/[\p{Cc}\p{Cs}]/u.test(value)
}
