import { posix } from "node:path"
import { isDeepStrictEqual } from "node:util"

import { promptInput } from "./prompt-input.mjs"
import { validId } from "./records.mjs"

export function workspaceBody(plan) {
  const { workspace, session, pane } = expectedChat(plan, launchTarget(plan))
  return { workspace, session: { ...session, deferAgentSession: true }, pane }
}

export function verifyWorkspace(plan, response) {
  verifyChat(plan, response, launchTarget(plan))
}

export function inspectWorkspace(plan, navigation, cursor = 0) {
  const matches = openingMatches(plan, navigation)
  const observed = Object.values(matches).some((rows) => rows.length > 0)
  if (!completeNavigation(navigation) || navigation.eventCursor < cursor)
    return { kind: "unknown", observed }

  const target = launchTarget(plan)
  verifyProject(plan, navigation.projects, target.location)
  if (plan.side) return inspectSide(plan, target, navigation, matches, observed)
  if (!observed) return { kind: "absent", checkout: openingCheckout(target, navigation.checkouts) }
  if (matches.checkout.length) throw new Error("Launch identifier used by a checkout")

  const chat = {}
  for (const kind of ["workspace", "session", "pane"]) {
    const rows = matches[kind]
    if (rows.length !== 1) throw new Error(`Expected one opening ${kind}`)
    chat[kind] = rows[0]
  }
  verifyChat(plan, chat, target)
  const checkout = openingCheckout(target, navigation.checkouts, chat.session.checkoutId)
  return { kind: "existing", chat, checkout }
}

export function sideBody(plan) {
  const { session } = workspaceBody(plan)
  return { ...session, createdBy: "user", ...(plan.account && { harnessAccountId: plan.account }) }
}

export function verifySideReceipt(plan, session) {
  const expected = expectedChat(plan, launchTarget(plan))
  verifySession(session, expected.session, plan, plan.side.checkout)
  if (plan.account !== session.harnessAccountId) throw new Error("Unexpected side chat account")
}

function inspectSide(plan, target, navigation, matches, observed) {
  const workspace = only(navigation.workspaces, (w) => sameId(w.id, plan.workspace), "workspace")
  const checkout = workspace.defaultCheckoutId
  if (
    !validId(checkout) ||
    checkout !== plan.side.checkout ||
    workspace.mainSessionId !== plan.main
  )
    throw new Error("Side chat owner changed")
  if (!observed) return { kind: "absent", checkout }
  if (
    matches.workspace.length ||
    matches.checkout.length ||
    matches.session.length !== 1 ||
    matches.pane.length !== 1
  )
    throw new Error("Side chat identity conflict")
  const [session] = matches.session
  const [pane] = matches.pane
  verifySideReceipt(plan, session)
  verifyPane(pane, expectedChat(plan, target).pane, plan, checkout, session.createdAt)
  return { kind: "existing", chat: { workspace, session, pane }, checkout }
}

export function verifyOpening(plan, navigation, page, queue, cursor = 0) {
  const { chat } = inspectWorkspace(plan, navigation, cursor)
  if (!chat || !snapshot(page)) throw new Error("Invalid opening snapshot")
  if (!isDeepStrictEqual(page.session, chat.session)) throw new Error("Opening session changed")
  verifyEmptyPage(plan, page)
  if (!emptyList(queue)) throw new Error("Opening prompt queue is not empty")
}

const uuid = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/
const titleLimit = 48
const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" })

function launchTarget(plan) {
  const { project, server, name, path, source, worktree } = plan
  const checkout = { projectId: project, serverId: server, path }
  if (worktree === undefined) {
    if (source !== undefined || plan.sourceIdentity !== undefined)
      throw new Error("Missing prepared worktree")
    return { name, location: { folderPath: path }, checkout }
  }

  const separate = projectPath(source) && projectPath(path) && source !== path
  if (plan.scratch !== false || !separate) throw new Error("Invalid worktree directories")

  verifyRow("worktree", worktree, { ...checkout, name: posix.basename(path) })
  const named = nonempty(worktree.name) && nonempty(worktree.branch)
  if (!validId(worktree.id) || !named) throw new Error("Invalid worktree")

  const worktreeName = worktree.name
  return {
    name: worktreeName,
    location: { folderPath: source, isGitRepository: true },
    session: { worktreeName },
    checkout: { ...checkout, worktreeId: worktree.id, worktreeName },
    branch: worktree.branch
  }
}

function expectedChat(plan, target) {
  verifyPlan(plan)
  const { project, workspace, path, session, harness, config } = plan
  const title = chatTitle(plan.text)
  return {
    workspace: {
      id: workspace,
      projectId: project,
      name: target.name,
      hasCustomName: false,
      rootDirectory: path
    },
    session: {
      id: session,
      projectId: project,
      workspaceId: workspace,
      ...target.session,
      harnessId: harness,
      title,
      origin: "codevisor",
      configSelections: { ...config }
    },
    pane: { id: session, title }
  }
}

function verifyPlan(plan) {
  const { server, project, workspace, session, harness, name, path, scratch, config } = plan
  if (![server, project, harness, workspace, session].every(validId))
    throw new Error("Invalid launch identity")
  const owner = plan.side
    ? workspace === plan.side.workspace && workspace === workspace.toLowerCase()
    : uuid.test(workspace)
  const distinct = owner && uuid.test(session) && workspace !== session
  if (!distinct) throw new Error("Expected separate workspace and session UUIDs")

  const local = typeof scratch === "boolean" && nonempty(name) && projectPath(path)
  if (!local) throw new Error("Invalid launch project")
  if (!selections(config, plan.modelField)) throw new Error("Invalid launch configuration")
  if (!promptInput(plan)) throw new Error("Expected an ordinary prompt")
}

function nonempty(value) {
  return typeof value === "string" && value.trim() !== "" && !/[\p{Cc}\p{Cs}]/u.test(value)
}

function projectPath(path) {
  if (!nonempty(path) || !posix.isAbsolute(path)) return false
  return !path.endsWith("/") && posix.normalize(path) === path
}

function selections(config, modelField = "model") {
  if (!record(config) || !nonempty(modelField) || !Object.hasOwn(config, modelField)) return false
  return Object.entries(config).every(([key, value]) => nonempty(key) && nonempty(value))
}

function chatTitle(text) {
  if (text === "") return "New session"
  const [line] = text.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "").split("\n", 1)
  let count = 0
  for (const { index } of graphemes.segment(line)) {
    if (count === titleLimit) return line.slice(0, index) + "…"
    count++
  }
  return line
}

function verifyChat(plan, response, target) {
  const expected = expectedChat(plan, target)
  const checkoutId = response?.workspace?.defaultCheckoutId
  if (!validId(checkoutId)) throw new Error("Missing workspace checkout")

  verifyOwner(response.workspace, expected, plan.server)
  verifyBranch(response.workspace, target.branch)
  verifySession(response.session, expected.session, plan, checkoutId)
  verifyPane(response.pane, expected.pane, plan, checkoutId, response.session.createdAt)
}

function verifyOwner(workspace, expected, serverId) {
  const { id, title } = expected.session
  const placeholder = title === "New Chat" || title === "New Session"
  verifyRow("workspace", workspace, {
    ...expected.workspace,
    name: placeholder ? expected.workspace.name : title,
    serverId,
    isArchived: false,
    mainSessionId: id
  })
}

function verifySession(session, expected, plan, checkoutId) {
  verifyRow("session", session, {
    ...expected,
    serverId: plan.server,
    cwd: plan.path,
    checkoutId,
    agentSessionId: "",
    sidebarState: "idle",
    hasUnreadError: false,
    actionRequired: false,
    pendingPlanApproval: false
  })

  if (plan.account && session.harnessAccountId && session.harnessAccountId !== plan.account)
    throw new Error("Launch account changed")
  if (session.harnessAccountId !== undefined && !validId(session.harnessAccountId))
    throw new Error("Invalid launch account")
  if ((plan.side || session.createdBy !== undefined) && session.createdBy !== "user")
    throw new Error("Unexpected session creator")
  if (!unstarted(session)) throw new Error("Session is not a new ordinary chat")
}

function unstarted(session) {
  const { latestAttentionSequence, lastSeenAttentionSequence, unreadCount } = session
  const attention = [latestAttentionSequence, lastSeenAttentionSequence, unreadCount]
  return (
    attention.every((value) => value === undefined || value === 0) &&
    session.updatedAt === undefined &&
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

function verifyPane(pane, expected, plan, checkoutId, createdAt) {
  verifyRow("pane", pane, {
    ...expected,
    workspaceId: plan.workspace,
    providerId: "codevisor",
    paneType: "chat",
    resourceKind: "session",
    resourceId: plan.session,
    metadata: undefined,
    terminalActivity: undefined,
    liveTitle: undefined,
    revision: 1,
    updatedAt: undefined,
    checkoutId,
    createdAt
  })
  if (pane.resourceServerId !== undefined && pane.resourceServerId !== plan.server)
    throw new Error("Chat pane is on another server")
}

function snapshot(value) {
  return record(value) && Number.isSafeInteger(value.eventCursor) && value.eventCursor >= 0
}

function completeNavigation(navigation) {
  if (!snapshot(navigation) || navigation.deleted !== undefined) return false
  const { projects, workspaces, sessions, panes, checkouts } = navigation
  return (
    listed(projects) &&
    listed(workspaces, ["mainSessionId", "defaultCheckoutId"]) &&
    listed(sessions, ["workspaceId", "checkoutId"]) &&
    listed(panes, ["resourceId", "checkoutId"]) &&
    panes.every((row) => nonempty(row.workspaceId)) &&
    listed(checkouts, ["retiredAt"]) &&
    checkouts.every((row) => nonempty(row.serverId) && nonempty(row.path))
  )
}

function listed(rows, references = []) {
  if (!Array.isArray(rows)) return false
  for (const row of rows) {
    if (!record(row) || !nonempty(row.id)) return false
    if (references.some((key) => row[key] !== undefined && !nonempty(row[key]))) return false
  }
  return true
}

function openingMatches({ workspace, session, side }, navigation) {
  const reserved = (value) => (!side && sameId(value, workspace)) || sameId(value, session)
  function matching(rows, fields) {
    if (!Array.isArray(rows)) return []
    return rows.filter((row) => fields.some((key) => reserved(row?.[key])))
  }
  return {
    workspace: matching(navigation?.workspaces, ["id", "mainSessionId", "defaultCheckoutId"]),
    session: matching(navigation?.sessions, ["id", "workspaceId", "checkoutId"]),
    pane: matching(navigation?.panes, ["id", "workspaceId", "resourceId", "checkoutId"]),
    checkout: matching(navigation?.checkouts, ["id"])
  }
}

function verifyProject(plan, projects, location) {
  const project = only(projects, (row) => sameId(row.id, plan.project), "project")
  verifyRow("project", project, { id: plan.project, name: plan.name })
  const scratch = project.isScratch === undefined ? false : project.isScratch
  if (scratch !== plan.scratch) throw new Error("Project type changed")

  const local = only(project.locations, (row) => sameId(row.serverId, plan.server), "location")
  verifyRow("location", local, {
    projectId: plan.project,
    serverId: plan.server,
    ...location
  })
  if (!validId(local.id)) throw new Error("Invalid project location")
}

function openingCheckout(target, checkouts, id) {
  const live = (row) => claimsCheckout(row, target.checkout)
  id ??= checkouts.find(live)?.id
  if (id === undefined) return undefined
  if (!validId(id)) throw new Error("Invalid project checkout")
  const checkout = only(checkouts, (row) => sameId(row.id, id) || live(row), "checkout")
  verifyRow("checkout", checkout, { id, ...target.checkout })
  if (checkout.retiredAt !== undefined) throw new Error("Project checkout was retired")
  verifyBranch(checkout, target.branch)
  return { id, createdAt: checkout.createdAt }
}

function claimsCheckout(row, checkout) {
  if (!sameId(row.serverId, checkout.serverId) || row.retiredAt != null) return false
  if (row.path === checkout.path) return true
  if (checkout.worktreeId === undefined) return false
  if (sameId(row.worktreeId, checkout.worktreeId)) return true
  return sameId(row.projectId, checkout.projectId) && row.worktreeName === checkout.worktreeName
}

function verifyBranch({ git }, branch) {
  if (branch === undefined || git === undefined) return
  const matches = record(git) && git.branch === branch && git.detachedHead === undefined
  if (!matches) throw new Error("Unexpected worktree branch")
}

function sameId(value, id) {
  return typeof value === "string" && value.toLowerCase() === id.toLowerCase()
}

function only(rows, matches, kind) {
  if (!Array.isArray(rows)) throw new Error(`Missing ${kind} listing`)
  const candidates = rows.filter((row) => record(row) && matches(row))
  if (candidates.length !== 1) throw new Error(`Expected one opening ${kind}`)
  return candidates[0]
}

function verifyRow(kind, row, expected) {
  if (!record(row) || !nonempty(row.createdAt) || !available(row, expected))
    throw new Error(`Unavailable opening ${kind}`)
  for (const [key, value] of Object.entries(expected)) {
    if (!isDeepStrictEqual(row[key], value)) throw new Error(`Unexpected ${kind} ${key}`)
  }
}

function available(row, expected = {}) {
  return (
    (row.enabled === undefined || row.enabled === true) &&
    off(row.disabled) &&
    off(row.blocked) &&
    off(row.isBot) &&
    off(row.isArchived) &&
    row.archivedAt === undefined &&
    row.worktreeId === expected.worktreeId &&
    row.worktreeName === expected.worktreeName &&
    emptyMap(row.labels)
  )
}

function verifyEmptyPage(plan, page) {
  const { items, conversation, promptQueue, stateUpdates, backgroundTasks } = page
  const lists = [items, conversation, promptQueue, stateUpdates, backgroundTasks]
  if (!lists.every(emptyList) || !initialPage(page)) throw new Error("Chat already has activity")
  if (!available(page) || !unblocked(page)) throw new Error("Chat is blocked")
  if (!completedSetup(plan, page.setupActivities)) throw new Error("Unexpected setup activity")
}

function initialPage(page) {
  return (
    page.hasMore === false &&
    page.hasNewer === false &&
    page.pendingPlanApproval === false &&
    page.nextBefore === undefined &&
    page.nextAfter === undefined &&
    page.skills === undefined &&
    page.sessionPlan === undefined &&
    page.goal === undefined
  )
}

function completedSetup(plan, activities) {
  if (!Array.isArray(activities)) return false
  const seen = new Set()
  for (const setup of activities) {
    if (!record(setup) || seen.has(setup.kind)) return false
    if (setup.state !== "completed" || setup.projectId !== plan.project) return false
    if (!matchesSetup(plan, setup)) return false
    seen.add(setup.kind)
  }
  return true
}

function matchesSetup({ project, server, source, path, worktree, side }, setup) {
  if (worktree === undefined) return matchesProjectSetup(setup, project, path)
  if (!matchesSetupReferences(setup, server)) return false
  if (setup.kind === "worktree.setup") return matchesWorktreeSetup(setup, worktree, side)
  return (
    matchesProjectSetup(setup, project, source) &&
    setup.worktreeId === undefined &&
    setup.worktreeName === undefined
  )
}

function matchesWorktreeSetup(setup, worktree, side) {
  if (side && setup.subjectId === worktree.id && setup.worktreeId === worktree.id) {
    return (
      nonempty(setup.name) &&
      nonempty(setup.branch) &&
      (setup.worktreeName === undefined || setup.worktreeName === setup.name)
    )
  }
  return (
    setup.subjectId === worktree.id &&
    setup.worktreeId === worktree.id &&
    setup.name === worktree.name &&
    setup.branch === worktree.branch &&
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

function off(value) {
  return value === undefined || value === false
}

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function emptyMap(value) {
  return value === undefined || (record(value) && Object.keys(value).length === 0)
}

function emptyList(value) {
  return Array.isArray(value) && value.length === 0
}
