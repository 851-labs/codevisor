import assert from "node:assert/strict"
import { test } from "node:test"

import {
  inspectWorkspace,
  verifyOpening,
  verifyWorkspace,
  workspaceBody
} from "./launch-workspace.mjs"

const workspace = "1b403f5a-472f-4845-9a9a-7fc81fe67750"
const session = "3809f974-401c-4196-821c-d22b3cfc997e"
const createdAt = "2026-04-13T17:10:00.000Z"
const path = "/projects/App + Tests"

function plan() {
  return {
    server: "local",
    project: "project",
    name: "App",
    path,
    scratch: false,
    workspace,
    session,
    harness: "codex",
    config: { model: "provider/large", thought_level: "high" },
    text: "  Check launch\nKeep the second line private."
  }
}

test("the POST creates a deferred chat in the project folder with the session as its pane", () => {
  const request = plan()
  const body = workspaceBody(request)
  assert.deepEqual(body, {
    workspace: {
      id: workspace,
      projectId: "project",
      name: "App",
      hasCustomName: false,
      rootDirectory: path
    },
    session: {
      id: session,
      projectId: "project",
      workspaceId: workspace,
      harnessId: "codex",
      title: "Check launch",
      deferAgentSession: true,
      origin: "codevisor",
      configSelections: { model: "provider/large", thought_level: "high" }
    },
    pane: { id: session, title: "Check launch" }
  })
  body.session.configSelections.model = "other"
  assert.equal(request.config.model, "provider/large")
})

test("only a 49th grapheme on the first trimmed line adds an ellipsis", () => {
  const full = "e\u0301".repeat(47) + "👨‍👩‍👧‍👦"
  const cases = [
    ["", full],
    ["x", full + "…"]
  ]
  for (const [suffix, expected] of cases) {
    const text = ` \n\t${full}${suffix}\nMore`
    const body = workspaceBody({ ...plan(), text })
    assert.equal(body.session.title, expected)
    assert.equal(body.pane.title, expected)
  }
})

test("a launch needs fresh distinct ids, a local folder, a model and ordinary text", () => {
  for (const change of [
    { server: "bad/server" },
    { project: "" },
    { harness: "bad harness" },
    { account: null },
    { account: false },
    { account: 0 },
    { account: "" },
    { account: "bad/account" },
    { workspace: "workspace" },
    { session: workspace },
    { session: "session" },
    { name: " " },
    { path: "relative" },
    { path: "/a/../b" },
    { scratch: "false" },
    { config: { effort: "high" } },
    { config: { model: " " } },
    { config: { model: "large", effort: 1 } },
    { text: "/goal finish" }
  ]) {
    assert.throws(() => workspaceBody({ ...plan(), ...change }), Error, JSON.stringify(change))
  }
})

test("workspace receipts and recovery must match the requested account exactly", () => {
  const request = { ...plan(), account: "active-account" }
  const response = createdChat()
  assert.equal(verifyWorkspace(request, response), undefined)

  for (const account of [undefined, "ACTIVE-ACCOUNT"]) {
    if (account === undefined) delete response.session.harnessAccountId
    else response.session.harnessAccountId = account
    assert.throws(() => verifyWorkspace(request, response), /harnessAccountId/)
    assert.throws(() => inspectWorkspace(request, opening(response).navigation), /harnessAccountId/)
  }
})

test("a deferred chat accepts a server-selected account before its agent starts", () => {
  const response = createdChat()
  const data = opening(response)
  const { projects, checkouts, sessions } = data.navigation
  projects[0].locations.unshift({ ...location(), serverId: "remote", folderPath: "/other" })
  checkouts.unshift({ ...checkouts[0], id: "retired", retiredAt: createdAt })
  sessions.unshift({ ...sessions[0], workspaceId: "other", id: "prior", agentSessionId: "started" })

  const before = structuredClone(data)
  assert.equal(verifyWorkspace(data.plan, response), undefined)
  assert.equal(verify(data), undefined)
  assert.deepEqual(data, before)
})

test("a recovered scratch opening keeps the project name for a placeholder chat title", () => {
  const response = createdChat()
  response.workspace.name = "App"
  response.pane.title = "New Chat"
  response.pane.resourceServerId = "local"
  response.session.title = "New Chat"
  delete response.session.harnessAccountId

  const data = opening(response)
  data.plan.scratch = true
  data.navigation.projects[0].isScratch = true
  data.plan.text = "New Chat"
  assert.equal(verify(data), undefined)
})

test("the POST must return the planned main chat, checkout and local Codevisor pane", () => {
  for (const [part, changes] of Object.entries({
    workspace: [
      { id: "reused" },
      { serverId: "other" },
      { projectId: "other" },
      { mainSessionId: "other" },
      { defaultCheckoutId: undefined },
      { rootDirectory: "/other" },
      { name: "App" },
      { hasCustomName: true },
      { isArchived: true },
      { labels: { "codevisor-sandbox": "guest" } }
    ],
    pane: [
      { id: "other" },
      { workspaceId: "other" },
      { resourceId: "other" },
      { resourceKind: "terminal" },
      { resourceServerId: "other" },
      { providerId: "plugin" },
      { paneType: "browser" },
      { revision: 2 },
      { updatedAt: createdAt },
      { terminalActivity: "working" },
      { metadata: "{}" },
      { checkoutId: "other" },
      { title: "Renamed" },
      { createdAt: "2026-01-01T00:00:00.000Z" }
    ],
    session: [
      { id: "other" },
      { serverId: "other" },
      { projectId: "other" },
      { workspaceId: "other" },
      { checkoutId: "other" },
      { cwd: "/other" },
      { origin: "imported" },
      { title: "Renamed" },
      { harnessId: "other" },
      { harnessAccountId: "" },
      { harnessAccountId: null },
      { agentSessionId: undefined },
      { agentSessionId: "native" },
      { configSelections: { model: "provider/large" } },
      { configSelections: { ...plan().config, speed: "fast" } },
      { unavailableConfigSelections: { thought_level: "high" } }
    ]
  })) {
    for (const change of changes) {
      const response = createdChat()
      Object.assign(response[part], change)
      const field = part + "." + Object.keys(change)[0]
      assert.throws(() => verifyWorkspace(plan(), response), Error, field)
    }
  }
})

function withoutChat() {
  const { navigation } = opening()
  return { ...navigation, workspaces: [], sessions: [], panes: [] }
}

test("even a single surviving reference prevents recreating a workspace", () => {
  const other = { id: "other", workspaceId: "elsewhere" }
  for (const [list, reference] of [
    ["workspaces", { id: workspace.toUpperCase() }],
    ["workspaces", { mainSessionId: session.toUpperCase() }],
    ["workspaces", { defaultCheckoutId: workspace }],
    ["sessions", { id: session.toUpperCase() }],
    ["sessions", { workspaceId: workspace.toUpperCase() }],
    ["sessions", { checkoutId: session }],
    ["panes", { id: session.toUpperCase(), paneType: "terminal" }],
    ["panes", { workspaceId: workspace.toUpperCase() }],
    ["panes", { checkoutId: workspace }],
    ["panes", { resourceKind: "session", resourceId: session.toUpperCase() }],
    ["panes", { resourceId: session }],
    ["checkouts", { id: session, serverId: "local", path: "/elsewhere" }]
  ]) {
    const navigation = withoutChat()
    navigation[list].push({ ...other, ...reference })
    assert.throws(() => inspectWorkspace(plan(), navigation), Error, JSON.stringify(reference))
  }
})

test("an empty launch needs an unambiguous project checkout or no live checkout", () => {
  const navigation = withoutChat()
  const [checkout] = navigation.checkouts
  for (const change of [{ id: "duplicate" }, { id: "CHECKOUT", path: "/elsewhere" }]) {
    const checkouts = [checkout, { ...checkout, ...change }]
    assert.throws(() => inspectWorkspace(plan(), { ...navigation, checkouts }))
  }
  for (const change of [{ projectId: "other" }, { worktreeName: "topic" }]) {
    const checkouts = [{ ...checkout, ...change }]
    assert.throws(() => inspectWorkspace(plan(), { ...navigation, checkouts }))
  }

  checkout.retiredAt = createdAt
  assert.deepEqual(inspectWorkspace(plan(), navigation), { kind: "absent", checkout: undefined })
})

test("an unreadable listing or navigation delta cannot establish absence", () => {
  const navigation = withoutChat()
  for (const change of [
    { deleted: [] },
    { eventCursor: -1 },
    { eventCursor: 1.5 },
    { projects: undefined },
    { workspaces: [null] },
    { sessions: [{}] },
    { panes: [{ id: "p" }] },
    { checkouts: undefined }
  ]) {
    const result = inspectWorkspace(plan(), { ...navigation, ...change })
    assert.equal(result.kind, "unknown", Object.keys(change)[0])
  }
})

test("navigation must have a single owner for every part of the opening", () => {
  for (const key of ["projects", "workspaces", "panes", "sessions", "checkouts"]) {
    const data = opening()
    const rows = data.navigation[key]
    rows.push({ ...rows[0], id: rows[0].id.toUpperCase() })
    assert.throws(() => verify(data), Error, key)
    rows.length = 0
    assert.throws(() => verify(data), Error, key)
  }

  for (const [key, extra] of [
    ["workspaces", { mainSessionId: session }],
    ["sessions", { workspaceId: workspace }],
    ["panes", { workspaceId: workspace, paneType: "terminal" }],
    ["panes", { workspaceId: "other", resourceKind: "session", resourceId: session }],
    ["checkouts", { serverId: "local", path }]
  ]) {
    const data = opening()
    data.navigation[key].push({ id: "other", ...extra })
    assert.throws(() => verify(data), Error, key)
  }
})

test("only the planned non-bot project and live project checkout can host the opening", () => {
  rejectChanges(
    (data) => data.navigation.projects[0],
    [
      { isBot: true },
      { isScratch: true },
      { name: "Other" },
      { locations: [] },
      { locations: [{ ...location(), folderPath: "/other" }] },
      { locations: [location(), { ...location(), serverId: "LOCAL" }] }
    ]
  )
  rejectChanges(
    (data) => data.navigation.checkouts[0],
    [
      { retiredAt: createdAt },
      { path: "/other" },
      { projectId: "other" },
      { serverId: "remote" },
      { worktreeId: "tree" },
      { worktreeName: "topic" }
    ]
  )
})

test("navigation and detail must agree and both must describe an unstarted chat", () => {
  rejectChanges(
    (data) => data.page.session,
    [
      { harnessAccountId: "another" },
      { createdAt: "2026-01-01T00:00:00.000Z" },
      { agentSessionId: "started" },
      { configSelections: { ...plan().config, model: "other" } }
    ]
  )

  for (const change of [
    { configSelections: { ...plan().config, thought_level: "low" } },
    { agentSessionId: null },
    { worktreeName: "topic" },
    { isArchived: true },
    { isDetached: true },
    { createdByAgentId: "agent" },
    { forkedFromAgentId: "parent" },
    { sidebarState: "unread" },
    { sidebarState: "inProgress" },
    { updatedAt: createdAt },
    { workingStartedAt: createdAt },
    { unreadCount: 1 },
    { actionRequired: true },
    { pendingPlanApproval: true },
    { lastTurnFailure: "error" },
    { usage: { inputTokens: 1 } }
  ]) {
    const data = opening()
    Object.assign(data.navigation.sessions[0], change)
    Object.assign(data.page.session, change)
    assert.throws(() => verify(data), Error, Object.keys(change)[0])
  }
})

test("both queues and all chat activity must be empty before the first prompt", () => {
  for (const key of ["items", "conversation", "promptQueue", "stateUpdates", "backgroundTasks"]) {
    const data = opening()
    data.page[key] = [{ id: "previous" }]
    assert.throws(() => verify(data), Error, key)
    delete data.page[key]
    assert.throws(() => verify(data), Error, key)
  }
  for (const queue of [undefined, {}, [{ sessionId: session, steered: true }]]) {
    assert.throws(() => verify({ ...opening(), queue }))
  }

  rejectChanges((data) => data.navigation, [{ eventCursor: undefined }])
  rejectChanges(
    (data) => data.page,
    [
      { eventCursor: -1 },
      { hasMore: true },
      { hasNewer: true },
      { nextAfter: "after:1" },
      { blocked: true },
      { pendingQuestion: {} },
      { pendingPlanApproval: true },
      { goal: { status: "complete" } },
      { sessionPlan: { entries: [] } },
      { updateGate: {} },
      { autoResume: {} },
      { skills: { skills: [] } }
    ]
  )
})

test("completed setup for this project can precede the first chat", () => {
  const data = opening()
  const setup = {
    kind: "project.setup",
    state: "completed",
    subjectId: "project",
    projectId: "project",
    folderPath: path
  }
  data.page.setupActivities = [setup]
  assert.equal(verify(data), undefined)
  for (const change of [{ state: "started" }, { kind: "worktree.setup" }, { subjectId: "other" }]) {
    data.page.setupActivities = [{ ...setup, ...change }]
    assert.throws(() => verify(data))
  }
})

function verify({ plan: expected, navigation, page, queue }) {
  return verifyOpening(expected, navigation, page, queue)
}

function rejectChanges(select, changes) {
  for (const change of changes) {
    const data = opening()
    Object.assign(select(data), change)
    assert.throws(() => verify(data), Error, Object.keys(change)[0])
  }
}

function location() {
  return { id: "location", projectId: "project", serverId: "local", folderPath: path, createdAt }
}

function summary() {
  return {
    projectId: "project",
    serverId: "local",
    createdAt,
    id: session,
    workspaceId: workspace,
    checkoutId: "checkout",
    cwd: path,
    title: "Check launch",
    origin: "codevisor",
    harnessId: "codex",
    harnessAccountId: "active-account",
    agentSessionId: "",
    configSelections: { thought_level: "high", model: "provider/large" },
    sidebarState: "idle",
    sidebarStateChangedAt: createdAt,
    latestAttentionSequence: 0,
    lastSeenAttentionSequence: 0,
    unreadCount: 0,
    actionRequired: false,
    hasUnreadError: false,
    pendingPlanApproval: false,
    usage: {}
  }
}

function createdChat() {
  const home = {
    projectId: "project",
    serverId: "local",
    createdAt,
    id: workspace,
    name: "Check launch",
    handle: "peach",
    isArchived: false,
    hasCustomName: false,
    mainSessionId: session,
    defaultCheckoutId: "checkout",
    rootDirectory: path
  }
  const pane = {
    id: session,
    workspaceId: workspace,
    checkoutId: "checkout",
    providerId: "codevisor",
    paneType: "chat",
    resourceKind: "session",
    resourceId: session,
    title: "Check launch",
    revision: 1,
    createdAt
  }
  return { workspace: home, session: summary(), pane }
}

function opening(response = createdChat()) {
  const project = {
    id: "project",
    name: "App",
    createdAt,
    origin: "codevisor",
    locations: [location()]
  }
  const navigation = {
    eventCursor: 40,
    projects: [project],
    workspaces: [response.workspace],
    sessions: [response.session],
    panes: [response.pane],
    checkouts: [{ id: "checkout", serverId: "local", projectId: "project", createdAt, path }]
  }
  const page = {
    session: structuredClone(response.session),
    items: [],
    conversation: [],
    promptQueue: [],
    hasMore: false,
    hasNewer: false,
    eventCursor: 2,
    pendingPlanApproval: false,
    setupActivities: [],
    stateUpdates: [],
    backgroundTasks: [],
    usage: {}
  }
  return { plan: plan(), navigation, page, queue: [] }
}
