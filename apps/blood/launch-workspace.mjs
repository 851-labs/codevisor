import { posix } from "node:path"
import { isDeepStrictEqual } from "node:util"

import { promptInput } from "./prompt-input.mjs"
import { validId } from "./records.mjs"

export function workspaceBody(plan) {
  const { workspace, session, pane } = expectedChat(plan)
  return { workspace, session: { ...session, deferAgentSession: true }, pane }
}

export function verifyWorkspace(plan, response) {
  const expected = expectedChat(plan)
  const checkoutId = response?.workspace?.defaultCheckoutId
  if (!validId(checkoutId)) throw new Error("Missing workspace checkout")

  verifyOwner(response.workspace, expected, plan.server)
  verifySession(response.session, expected.session, plan, checkoutId)
  verifyPane(response.pane, expected.pane, plan, checkoutId, response.session.createdAt)
}

export function inspectWorkspace(plan, navigation, cursor = 0) {
  const matches = openingMatches(plan, navigation)
  const observed = Object.values(matches).some((rows) => rows.length > 0)
  if (!completeNavigation(navigation) || navigation.eventCursor < cursor)
    return { kind: "unknown", observed }

  verifyProject(plan, navigation.projects)
  if (!observed) return { kind: "absent", checkout: projectCheckout(plan, navigation.checkouts) }
  if (matches.checkout.length) throw new Error("Launch identifier used by a checkout")

  const chat = {}
  for (const kind of ["workspace", "session", "pane"]) {
    const rows = matches[kind]
    if (rows.length !== 1) throw new Error(`Expected one opening ${kind}`)
    chat[kind] = rows[0]
  }
  verifyWorkspace(plan, chat)
  const checkout = projectCheckout(plan, navigation.checkouts, chat.session.checkoutId)
  return { kind: "existing", chat, checkout }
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

function expectedChat(plan) {
  verifyPlan(plan)
  const { project, workspace, name, path, session, harness, config } = plan
  const title = chatTitle(plan.text)
  return {
    workspace: {
      id: workspace,
      projectId: project,
      name,
      hasCustomName: false,
      rootDirectory: path
    },
    session: {
      id: session,
      projectId: project,
      workspaceId: workspace,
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
  const distinct = uuid.test(workspace) && uuid.test(session) && workspace !== session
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
  if (session.createdBy !== undefined && session.createdBy !== "user")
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

function openingMatches({ workspace, session }, navigation) {
  const reserved = (value) => sameId(value, workspace) || sameId(value, session)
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

function verifyProject(plan, projects) {
  const project = only(projects, (row) => sameId(row.id, plan.project), "project")
  verifyRow("project", project, { id: plan.project, name: plan.name })
  const scratch = project.isScratch === undefined ? false : project.isScratch
  if (scratch !== plan.scratch) throw new Error("Project type changed")

  const local = only(project.locations, (row) => sameId(row.serverId, plan.server), "location")
  verifyRow("location", local, {
    projectId: plan.project,
    serverId: plan.server,
    folderPath: plan.path
  })
  if (!validId(local.id)) throw new Error("Invalid project location")
}

function projectCheckout({ server, project, path }, checkouts, id) {
  const live = (row) => sameId(row.serverId, server) && row.path === path && row.retiredAt == null
  id ??= checkouts.find(live)?.id
  if (id === undefined) return undefined
  if (!validId(id)) throw new Error("Invalid project checkout")
  const checkout = only(checkouts, (row) => sameId(row.id, id) || live(row), "checkout")
  verifyRow("checkout", checkout, { id, projectId: project, serverId: server, path })
  if (checkout.retiredAt !== undefined) throw new Error("Project checkout was retired")
  return { id, createdAt: checkout.createdAt }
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
  if (!record(row) || !nonempty(row.createdAt) || !available(row))
    throw new Error(`Unavailable opening ${kind}`)
  for (const [key, value] of Object.entries(expected)) {
    if (!isDeepStrictEqual(row[key], value)) throw new Error(`Unexpected ${kind} ${key}`)
  }
}

function available(row) {
  return (
    (row.enabled === undefined || row.enabled === true) &&
    off(row.disabled) &&
    off(row.blocked) &&
    off(row.isBot) &&
    off(row.isArchived) &&
    row.archivedAt === undefined &&
    row.worktreeId === undefined &&
    row.worktreeName === undefined &&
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
  if (emptyList(activities)) return true
  if (!Array.isArray(activities) || activities.length !== 1) return false
  const [setup] = activities
  return (
    setup?.kind === "project.setup" &&
    setup.state === "completed" &&
    setup.subjectId === plan.project &&
    setup.projectId === plan.project &&
    setup.folderPath === plan.path
  )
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
