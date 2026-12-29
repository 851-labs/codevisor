import assert from "node:assert/strict"
import { test } from "node:test"

import { chat, createdAt, later, sessionId } from "./delivery-fixture.mjs"
import { projectNavigation } from "./workspaces.mjs"

const info = { id: "local", machineId: "mac" }
const home = { id: sessionId, title: "Main", harness: "codex" }
const workspace = {
  id: "workspace",
  name: "Workspace",
  project: "Project",
  handle: "workspace",
  tabs: [],
  home
}
const working = { sidebarState: "inProgress", workingStartedAt: "1970-01-01T00:00:12Z" }
const child = {
  id: "child",
  serverId: "local",
  projectId: "other",
  createdAt,
  createdByAgentId: sessionId.toUpperCase(),
  createdByAgentMachineId: "local",
  ...working
}
const shell = {
  id: "shell",
  providerId: "codevisor",
  workspaceId: "workspace",
  paneType: "terminal",
  terminalActivity: "working"
}

function row(state, ...children) {
  const { navigation } = chat()
  Object.assign(navigation.sessions[0], { title: "Main" }, state)
  navigation.sessions.push(...children)
  return projectNavigation(info, navigation).workspaces[0]
}

test("chat marks prioritize errors, actions, work and unread independently of status", () => {
  const busy = { ...working, unreadCount: 1, lastTurnFailure: "error" }
  const question = { ...busy, actionRequired: true, actionRequiredKind: "question" }
  const cases = [
    [{ ...question, hasUnreadError: true }, "error", { status: "input", mark: "input" }],
    [question, "actionRequired", { status: "input", mark: "input" }],
    [busy, "working", { status: "working", mark: "working", working_since_ms: 12000 }],
    [
      { ...busy, hasUnreadError: true },
      "error",
      { status: "working", mark: "error", working_since_ms: 12000 }
    ],
    [{ unreadCount: 1 }, "unread", { mark: "unread" }],
    [{ hasUnreadError: true }, "error", { mark: "error" }],
    [{ lastTurnFailure: "error", unreadCount: 1 }, "unread", { status: "failed", mark: "failed" }],
    [
      { lastTurnFailure: "usageLimit", hasUnreadError: true },
      "error",
      { status: "limited", mark: "limited" }
    ]
  ]
  for (const [state, mark, indicators] of cases) {
    assert.deepEqual(row(state), { ...workspace, ...indicators, home: { ...home, mark } })
  }
})

test("plan approval wins over a question and requests outrank work and busy children", () => {
  const request = { ...working, actionRequired: true }
  for (const state of [
    { ...request, actionRequiredKind: "approval" },
    { ...request, actionRequiredKind: "planApproval" },
    { ...request, actionRequiredKind: "question", pendingPlanApproval: true }
  ]) {
    assert.deepEqual(row(state, child), {
      ...workspace,
      home: { ...home, mark: "actionRequired" },
      status: "approval",
      mark: "approval"
    })
  }
  assert.deepEqual(row({ pendingPlanApproval: true }), {
    ...workspace,
    status: "approval",
    mark: "approval"
  })
  assert.equal(row({ ...request, actionRequiredKind: "unknown" }).status, "input")
})

test("idle chats omit indicators even with stale state or malformed attention fields", () => {
  for (const state of [
    {},
    { sidebarState: "waitingForUser", actionRequiredKind: "approval" },
    { sidebarState: "errored", lastTurnFailure: "unknown" },
    { sidebarState: "unread", unreadCount: 0, workingStartedAt: later },
    { unreadCount: "1", hasUnreadError: "true", pendingPlanApproval: 1, actionRequired: "true" }
  ]) {
    assert.deepEqual(row(state), workspace)
  }
})

test("changing the displayed home moves its indicators without changing route proofs", () => {
  const { navigation, expected } = chat()
  const [pane] = navigation.panes
  const [main] = navigation.sessions
  Object.assign(main, working)
  pane.position = "b"
  navigation.panes.push({ ...pane, id: "first", position: "a", resourceId: "side" })
  navigation.sessions.push({ ...main, id: "side", actionRequired: true })

  const before = structuredClone(navigation)
  const projected = projectNavigation(info, navigation)
  const [initial] = projected.workspaces
  assert.equal(initial.home.mark, "working")
  assert.equal(initial.tabs[0].mark, "actionRequired")
  assert.equal(initial.status, "working")
  assert.equal(initial.working_since_ms, 12000)
  assert.deepEqual(navigation, before)

  delete navigation.workspaces[0].mainSessionId
  const next = projectNavigation(info, navigation)
  const [changed] = next.workspaces
  assert.equal(changed.home.mark, "actionRequired")
  assert.equal(changed.tabs[0].mark, "working")
  assert.equal(changed.status, "input")
  assert.equal(changed.mark, "input")
  assert.ok(!("working_since_ms" in changed))

  expected.paneCreated = pane.createdAt
  const side = { ...expected, id: "side", pane: "first" }
  assert.deepEqual([...projected.routes.values()], [side, expected])
  assert.deepEqual([...next.routes.values()], [side, expected])
})

test("a closed assigned main supplies only display state and yields to any eligible home", () => {
  const { navigation } = chat()
  const [main] = navigation.sessions
  const [pane] = navigation.panes
  Object.assign(main, working)
  navigation.panes = []
  navigation.sessions.unshift({ ...main, id: "side", actionRequired: true })

  const closed = projectNavigation(info, navigation)
  assert.equal(closed.routes.size, 0)
  assert.deepEqual(closed.workspaces[0], {
    ...workspace,
    home: null,
    status: "working",
    mark: "working",
    working_since_ms: 12000
  })

  navigation.panes = [{ ...pane, resourceId: "side" }]
  const open = projectNavigation(info, navigation)
  assert.deepEqual([...open.routes.keys()], ["side"])
  assert.equal(open.workspaces[0].home.id, "side")
  assert.equal(open.workspaces[0].status, "input")
})

test("rejected chat links cannot reappear as closed sessions", () => {
  const { navigation } = chat()
  const [pane] = navigation.panes
  Object.assign(navigation.sessions[0], working)
  for (const panes of [
    [{ ...pane, providerId: "plugin" }],
    [{ ...pane, workspaceId: "other" }],
    [{ ...pane, resourceServerId: "guest" }],
    [{ ...pane, resourceKind: "terminal" }],
    [{ ...pane, paneType: "other" }],
    [{ ...pane, resourceId: sessionId.toUpperCase() }],
    [pane, { ...pane, id: "PANE" }],
    [pane, { ...pane, id: "other", resourceId: sessionId.toUpperCase() }]
  ]) {
    const result = projectNavigation(info, { ...navigation, panes })
    assert.deepEqual(result.workspaces[0], { ...workspace, home: null })
    assert.equal(result.routes.size, 0)
  }
})

test("closed indicators require an unambiguous live assignment to this workspace", () => {
  const { navigation } = chat()
  const [main] = navigation.sessions
  Object.assign(main, working)
  navigation.panes = []
  const project = (sessions) => projectNavigation(info, { ...navigation, sessions }).workspaces[0]
  for (const sessions of [
    [main, { ...main, id: sessionId.toUpperCase() }],
    [{ ...main, serverId: "remote" }],
    [{ ...main, projectId: "other" }],
    [{ ...main, workspaceId: "other" }],
    [{ ...main, isArchived: true }],
    [{ ...main, archivedAt: later }],
    [{ ...main, createdAt: undefined }]
  ]) {
    assert.deepEqual(project(sessions), { ...workspace, home: null })
  }

  delete navigation.workspaces[0].mainSessionId
  assert.equal(project([main]).status, "working")
  assert.deepEqual(project([main, { ...main, id: "other" }]), { ...workspace, home: null })
})

test("a busy direct child can be outside the workspace and only outranks a final failure", () => {
  const failed = { lastTurnFailure: "error" }
  assert.deepEqual(row(failed, child), { ...workspace, status: "waiting", mark: "waiting" })
  assert.equal(row({ ...failed, ...working }, child).status, "working")
  const idle = { ...child, sidebarState: "idle" }
  const fork = {
    ...child,
    createdByAgentId: undefined,
    createdByAgentMachineId: undefined,
    forkedFromAgentId: sessionId,
    forkedFromAgentMachineId: "local"
  }
  for (const children of [
    [{ ...child, isDetached: true }],
    [{ ...child, isArchived: true }],
    [{ ...child, archivedAt: later }],
    [{ ...child, serverId: "guest" }],
    [{ ...child, createdByAgentMachineId: info.machineId }],
    [{ ...child, createdByAgentMachineId: undefined }],
    [{ ...child, createdByAgentId: "other" }],
    [fork],
    [{ ...child, forkedFromAgentId: "other", forkedFromAgentMachineId: "local" }],
    [child, { ...idle, id: "CHILD" }],
    [idle, { ...child, id: "grandchild", createdByAgentId: "child" }],
    [{ ...idle, actionRequired: true }],
    [{ ...idle, lastTurnFailure: "error" }]
  ]) {
    assert.deepEqual(row(failed, ...children), { ...workspace, status: "failed", mark: "failed" })
  }
})

test("waiting yields to visible unread counts and quiet ownership affects only the row", () => {
  const owned = { createdByAgentId: "owner", createdByAgentMachineId: "local", unreadCount: 1 }
  const fork = { forkedFromAgentId: "owner", forkedFromAgentMachineId: "local", unreadCount: 1 }
  const unread = row({ unreadCount: 1 }, child)
  assert.equal(unread.status, "waiting")
  assert.equal(unread.mark, "unread")
  assert.equal(row({ hasUnreadError: true }, child).mark, "waiting")
  assert.equal(row({ hasUnreadError: true, unreadCount: 1 }, child).mark, "error")
  assert.equal(row(owned, child).mark, "waiting")
  assert.equal(row({ ...owned, isDetached: true }, child).mark, "unread")
  assert.equal(row({ ...owned, createdByAgentId: sessionId.toUpperCase() }).mark, "unread")
  assert.equal(row(fork).mark, "unread")
  assert.deepEqual(row(owned), { ...workspace, home: { ...home, mark: "unread" } })
  const busy = row({ ...owned, ...working, hasUnreadError: true })
  assert.equal(busy.home.mark, "error")
  assert.equal(busy.mark, "working")
})

test("only an eligible working terminal in a chatless workspace is promoted", () => {
  const { navigation } = chat()
  const projected = (panes, sessions = []) =>
    projectNavigation(info, { ...navigation, panes, sessions }).workspaces[0]
  const tab = { id: "terminal:shell", kind: "terminal", title: "Terminal", detail: "working" }
  assert.deepEqual(projected([shell]), {
    ...workspace,
    home: null,
    tabs: [tab],
    status: "working",
    mark: "working"
  })
  const closed = projected([shell], navigation.sessions)
  assert.deepEqual(closed, { ...workspace, home: null, tabs: [tab] })
  const open = projected([shell, ...navigation.panes], navigation.sessions)
  assert.deepEqual(open, { ...workspace, home: { ...home, title: "private title" }, tabs: [tab] })
  for (const detail of ["idle", "done", "blocked", "error"]) {
    const result = projected([{ ...shell, terminalActivity: detail }])
    assert.deepEqual(result, { ...workspace, home: null, tabs: [{ ...tab, detail }] })
  }
  for (const panes of [
    [{ ...shell, metadata: '{"attachOnly":true}' }],
    [{ ...shell, providerId: "other" }],
    [{ ...shell, resourceServerId: "guest" }],
    [shell, { ...shell, id: "SHELL" }]
  ]) {
    assert.deepEqual(projected(panes), { ...workspace, home: null })
  }
})

test("the working clock takes only positive milliseconds from a zoned turn start", () => {
  const state = { ...working, sidebarStateChangedAt: later, updatedAt: createdAt }
  for (const [workingStartedAt, millis] of [
    ["1970-01-01T01:00:12.005+01:00", 12005],
    ["1969-12-31T23:00:00.001-01:00", 1],
    ["1970-01-01T00:00:00.123456789Z", 123],
    ["2000-02-29T00:00:00Z", 951782400000]
  ]) {
    assert.equal(row({ ...state, workingStartedAt }).working_since_ms, millis)
  }
  for (const workingStartedAt of [
    undefined,
    12000,
    "12000",
    "1970-01-01T00:00:00Z",
    "1969-12-31T23:59:59Z",
    "2026-05-01",
    "2026-05-01T01:00:00",
    "2026-02-29T00:00:00Z",
    "2026-04-31T00:00:00Z",
    "2026-05-01T24:00:00Z",
    "2026-05-01T01:00:00+00:60",
    "2026-05-01T01:00:00+24:00"
  ]) {
    const result = row({ ...state, workingStartedAt })
    assert.equal(result.status, "working")
    assert.ok(!("working_since_ms" in result), String(workingStartedAt))
  }
})
