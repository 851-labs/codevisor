import assert from "node:assert/strict"
import { test } from "node:test"

import { archiveScope } from "./archive-scope.mjs"
import { chat, createdAt, later, sessionId } from "./delivery-fixture.mjs"

const info = { kind: "local", id: "local", machineId: "mac", name: "Private machine" }
const workspaceId = "workspace"
const before = "2026-04-13T17:09:00.000Z"
const after = "2026-04-13T17:12:00.000Z"
const treePath = "/worktrees.noindex/project/topic"

function listing() {
  return chat().navigation
}

function replaceFirst(navigation, table, fields) {
  const [row, ...others] = navigation[table]
  return { ...navigation, [table]: [{ ...row, ...fields }, ...others] }
}

function retiredTree() {
  const navigation = chat(treePath).navigation
  const [checkout] = navigation.checkouts
  return {
    ...navigation,
    projects: listing().projects,
    checkouts: [{ ...checkout, worktreeName: "topic", worktreeId: "tree", retiredAt: after }],
    workspaces: [{ ...navigation.workspaces[0], isArchived: true, archivedAt: later }],
    sessions: [
      { ...navigation.sessions[0], worktreeName: "topic", isArchived: true, archivedAt: later }
    ]
  }
}

function pane(id, paneType, fields = {}) {
  return { id, paneType, providerId: "codevisor", workspaceId, createdAt, revision: 1, ...fields }
}

function denied(navigation, archived = false, reason) {
  assert.throws(() => archiveScope(info, navigation, workspaceId, archived), /unavailable/, reason)
}

function rejectRows(table, changes, navigation = listing(), archived = false) {
  for (const change of changes) {
    denied(replaceFirst(navigation, table, change), archived, table + " " + Object.keys(change))
  }
}

test("the scope names the default checkout and every assigned chat, including closed tabs", () => {
  const navigation = listing()
  const [main] = navigation.sessions
  const closed = { ...main, id: "alpha", agentSessionId: "", sidebarState: "unread" }
  const side = { ...main, id: "side", agentSessionId: "another-thread" }
  const sidePane = { ...navigation.panes[0], id: "side-pane", resourceId: "side" }
  const full = {
    ...navigation,
    sessions: [side, main, closed],
    panes: [sidePane, ...navigation.panes]
  }
  const original = structuredClone(full)

  const scope = archiveScope(info, full, workspaceId, false)
  const { identity, ...target } = scope
  assert.deepEqual(target, {
    id: "workspace",
    name: "Workspace",
    serverId: "local",
    projectId: "project",
    createdAt,
    root: "/project",
    checkout: "checkout",
    worktree: "",
    archived: false,
    sessionIds: ["alpha", sessionId, "side"]
  })
  assert.equal(typeof identity, "string")
  assert.deepEqual(full, original)

  const fresh = {
    ...full,
    eventCursor: full.eventCursor + 1,
    sessions: [
      main,
      closed,
      side,
      { ...main, id: "other", workspaceId: "elsewhere", agentSessionId: "" }
    ],
    panes: full.panes.toReversed()
  }
  assert.deepEqual(archiveScope(info, fresh, workspaceId, false), scope)
})

test("a workspace without chats can own a worktree before archive and after retirement", () => {
  const archived = retiredTree()
  const [checkout] = archived.checkouts
  const workspace = { ...archived.workspaces[0], mainSessionId: undefined }
  const empty = { ...archived, workspaces: [workspace], sessions: [], panes: [] }
  const active = {
    ...empty,
    workspaces: [{ ...workspace, isArchived: false, archivedAt: undefined }],
    checkouts: [
      { ...checkout, retiredAt: undefined },
      { ...listing().checkouts[0], id: "project-checkout" }
    ]
  }

  const live = archiveScope(info, active, workspaceId, false)
  assert.equal(live.root, treePath)
  assert.equal(live.worktree, "tree")
  assert.deepEqual(live.sessionIds, [])
  assert.equal(archiveScope(info, empty, workspaceId, true).archived, true)
  denied(replaceFirst(active, "checkouts", { retiredAt: later }))
})

test("restore uses the retired checkout record and the workspace's exact archive timestamp", () => {
  const navigation = retiredTree()
  const scope = archiveScope(info, navigation, workspaceId, true)
  assert.equal(scope.archived, true)
  assert.equal(scope.checkout, "checkout")
  assert.equal(scope.worktree, "tree")
  assert.equal(scope.root, treePath)
  assert.deepEqual(scope.sessionIds, [sessionId])

  rejectRows("workspaces", [{ archivedAt: undefined }, { archivedAt: before }], navigation, true)
  rejectRows(
    "sessions",
    [
      { isArchived: false },
      { archivedAt: undefined },
      { archivedAt: createdAt },
      { createdAt: after },
      { worktreeName: "other" }
    ],
    navigation,
    true
  )
  rejectRows(
    "checkouts",
    [
      { retiredAt: "bad" },
      { retiredAt: before },
      { worktreeName: undefined },
      { worktreeId: undefined },
      { worktreeName: "different" }
    ],
    navigation,
    true
  )
})

test("archive and restore require the expected initial state and an exact local snapshot", () => {
  const navigation = listing()
  denied(navigation, true)
  denied(retiredTree(), false)
  for (const expected of [undefined, null, 0, "false"]) {
    assert.throws(() => archiveScope(info, navigation, workspaceId, expected))
  }
  for (const id of ["WORKSPACE", "missing", "../workspace", ""]) {
    assert.throws(() => archiveScope(info, navigation, id, false))
  }
  for (const patch of [
    { id: "LOCAL" },
    { kind: undefined },
    { kind: "remote" },
    { machineId: "bad/id" },
    { machineId: undefined },
    { isRunner: true }
  ]) {
    assert.throws(() => archiveScope({ ...info, ...patch }, navigation, workspaceId, false))
  }
  for (const change of [{ deleted: [] }, { eventCursor: -1 }, { eventCursor: undefined }]) {
    denied({ ...navigation, ...change })
  }
})

test("missing tables, case aliases, replacement owners and invalid timestamps fail closed", () => {
  const navigation = listing()
  for (const key of ["projects", "workspaces", "sessions", "panes", "checkouts"]) {
    const rows = navigation[key]
    const [row] = rows
    denied({ ...navigation, [key]: undefined })
    denied({ ...navigation, [key]: [...rows, { ...row, id: row.id.toUpperCase() }] })
    rejectRows(key, [
      { createdAt: undefined },
      { createdAt: "2026-02-29T12:00:00Z" },
      { updatedAt: "2026-04-13T18:00:00" },
      { disabled: true }
    ])
  }
  for (const key of ["workspaces", "sessions", "checkouts"]) {
    rejectRows(key, [{ serverId: "other" }, { projectId: "PROJECT" }])
  }
  rejectRows("workspaces", [
    { name: "" },
    { name: "  Workspace" },
    { name: "Work\nspace" },
    { isArchived: undefined },
    { archivedAt: later },
    { mainSessionId: sessionId.toUpperCase() },
    { defaultCheckoutId: "CHECKOUT" },
    { defaultCheckoutId: undefined },
    { rootDirectory: "/elsewhere" }
  ])
})

test("a nonlocal or ambiguous project location cannot identify the default checkout", () => {
  const [location] = listing().projects[0].locations
  rejectRows("projects", [
    { origin: "imported" },
    { isArchived: true },
    { serverId: "remote" },
    { locations: [] },
    { locations: [location, { ...location, id: "extra", serverId: "LOCAL" }] },
    { locations: [location, { ...location, serverId: "other" }] },
    { locations: [{ ...location, id: "" }] },
    { locations: [{ ...location, projectId: "different" }] },
    { locations: [{ ...location, folderPath: "/another" }] },
    { locations: [{ ...location, createdAt: "unknown" }] }
  ])
  for (const path of ["/", "relative", "/project/", "/project/../other", "/project\n"]) {
    denied(chat(path).navigation)
  }
})

test("bot homes, sandbox placeholders and agent-owned chats stay outside both operations", () => {
  for (const navigation of [listing(), retiredTree()]) {
    const archived = navigation.workspaces[0].isArchived
    rejectRows("projects", [{ isBot: true }], navigation, archived)
    rejectRows(
      "workspaces",
      [
        { isBot: true },
        { labels: { "codevisor-sandbox": "box" } },
        { labels: { "codevisor-sandbox-restore": "box" } },
        { labels: { "codevisor-runner": "runner" } },
        { labels: [] }
      ],
      navigation,
      archived
    )
    rejectRows(
      "sessions",
      [
        { origin: "imported" },
        { latestBotMessage: { text: "private" } },
        { labels: { "codevisor-restored-agent-session": "thread" } },
        { createdBy: "agent" },
        { createdByAgentId: "owner" },
        { createdByAgentMachineId: "remote" },
        { forkedFromAgentId: "fork" },
        { forkedFromAgentMachineId: "elsewhere" },
        { isDetached: true }
      ],
      navigation,
      archived
    )
  }
})

test("a closed side chat can block archive even with an idle main", () => {
  const navigation = listing()
  const [main] = navigation.sessions
  const side = { ...main, id: "closed", agentSessionId: "side-thread", promptQueue: [] }
  const page = { ...navigation, sessions: [side, main] }
  assert.deepEqual(archiveScope(info, page, workspaceId, false).sessionIds, [sessionId, "closed"])

  rejectRows(
    "sessions",
    [
      { sidebarState: undefined },
      { sidebarState: "inProgress" },
      { sidebarState: "waitingForUser" },
      { sidebarState: "errored" },
      { sidebarState: "queued" },
      { workingStartedAt: later },
      { talkingToAgent: true },
      { hasUnreadError: true },
      { lastTurnFailure: "usageLimit" },
      { actionRequired: true },
      { actionRequiredKind: "approval" },
      { pendingPlanApproval: true },
      { pendingQuestion: {} },
      { autoResume: {} },
      { updateGate: {} },
      { queued: true },
      { promptQueue: [{ text: "private" }] },
      { queue: [{}] },
      { isArchived: true, archivedAt: later }
    ],
    page
  )
})

test("a main, pane or native thread cannot belong to a different workspace too", () => {
  const navigation = listing()
  const [workspace] = navigation.workspaces
  const [session] = navigation.sessions
  const [tab] = navigation.panes
  const other = { ...workspace, id: "outside", mainSessionId: sessionId.toUpperCase() }
  denied({ ...navigation, workspaces: [workspace, other] })
  denied({ ...navigation, panes: [tab, { ...tab, id: "other" }] })
  const claim = { ...tab, id: "other", workspaceId: "outside", resourceId: sessionId.toUpperCase() }
  denied({ ...navigation, panes: [claim] })
  denied({
    ...navigation,
    sessions: [session, { ...session, id: "other", workspaceId: "outside" }]
  })
  rejectRows("sessions", [
    { workspaceId: "WORKSPACE" },
    { workspaceId: "other" },
    { checkoutId: undefined },
    { cwd: "/different" },
    { worktreeName: "topic" },
    { agentSessionId: " " }
  ])
})

test("attached agents in other workspaces and loose children of closed chats block archive", () => {
  const navigation = listing()
  const [main] = navigation.sessions
  const closed = { ...main, id: "closed", agentSessionId: "" }
  const child = {
    ...main,
    id: "child",
    workspaceId: "elsewhere",
    agentSessionId: "helper",
    createdByAgentId: "CLOSED",
    createdByAgentMachineId: "local"
  }
  const withChild = (row) => ({ ...navigation, sessions: [main, closed, row] })
  denied(withChild(child))
  denied(withChild({ ...child, serverId: "remote", workspaceId: undefined }))
  const detached = withChild({ ...child, isDetached: true })
  assert.deepEqual(archiveScope(info, detached, workspaceId, false).sessionIds, [
    sessionId,
    "closed"
  ])
})

test("additional checkouts on a pane or a closed session cannot extend the operation", () => {
  for (const navigation of [listing(), retiredTree()]) {
    const archived = navigation.workspaces[0].isArchived
    const [checkout] = navigation.checkouts
    const extra = {
      ...checkout,
      id: "other",
      path: "/worktrees.noindex/project/extra",
      worktreeName: "extra",
      worktreeId: "other-tree"
    }
    const page = { ...navigation, checkouts: [checkout, extra] }
    const side = {
      ...page.sessions[0],
      id: "side",
      agentSessionId: "side-thread",
      checkoutId: extra.id,
      cwd: extra.path,
      worktreeName: extra.worktreeName
    }
    const browser = pane("page", "browser", { checkoutId: extra.id })
    denied({ ...page, sessions: [...page.sessions, side] }, archived)
    denied({ ...page, panes: [...page.panes, browser] }, archived)
  }
})

test("a reused worktree identity, ambiguous live place or shared tree is unsafe to restore", () => {
  const navigation = retiredTree()
  const [tree] = navigation.checkouts
  const other = { ...tree, id: "other", path: "/older/topic", worktreeId: "another" }
  for (const conflict of [
    { ...other, worktreeId: "TREE" },
    { ...other, retiredAt: undefined },
    { ...other, path: treePath, worktreeName: "alias", retiredAt: undefined }
  ]) {
    denied({ ...navigation, checkouts: [tree, conflict] }, true)
  }
  const shared = { ...navigation.workspaces[0], id: "outside", mainSessionId: undefined }
  denied({ ...navigation, workspaces: [...navigation.workspaces, shared] }, true)
  const tab = pane("page", "browser", { checkoutId: "checkout", workspaceId: "outside" })
  denied({ ...navigation, panes: [...navigation.panes, tab] }, true)
})

test("foreign panes, unresolved chat links and nested checkouts cannot enter the scope", () => {
  rejectRows("panes", [
    { providerId: "plugin-app" },
    { workspaceId: "WORKSPACE" },
    { resourceServerId: "guest" },
    { resourceId: sessionId.toUpperCase() },
    { resourceId: "unknown" },
    { resourceKind: "terminal" },
    { paneType: "browser" },
    { checkoutId: "other" },
    { revision: 0 }
  ])
  const navigation = listing()
  const nested = { ...navigation.checkouts[0], id: "nested", path: "/project/nested" }
  for (const resourceId of ["/project-other/a", "/project/../a", "/project/nested/a"]) {
    const file = pane("doc", "file", { resourceKind: "file", resourceId })
    denied({ ...navigation, panes: [file], checkouts: [...navigation.checkouts, nested] })
  }
})

test("a terminal must be an idle local resource with a unique key", () => {
  const navigation = listing()
  const shell = pane("shell", "terminal", { resourceKind: "terminal", resourceId: "key" })
  const page = { ...navigation, panes: [shell] }
  assert.deepEqual(archiveScope(info, page, workspaceId, false).sessionIds, [sessionId])
  rejectRows(
    "panes",
    [
      { metadata: '{"attachOnly":true}' },
      { metadata: '{"ownerChatSessionId":"other"}' },
      { metadata: "private terminal data" },
      { terminalActivity: "working" },
      { terminalActivity: "blocked" },
      { resourceId: "native-thread" }
    ],
    page
  )
  const duplicate = { ...shell, workspaceId: "other", id: "external", resourceId: "KEY" }
  denied({ ...page, panes: [shell, duplicate] })
})

test("private identity changes invalidate confirmation without exposing the underlying values", () => {
  const navigation = listing()
  const browser = pane("web", "browser", { metadata: '{"url":"https://private.invalid"}' })
  const file = pane("doc", "file", { resourceKind: "file", resourceId: "/project/private.txt" })
  const shell = pane("shell", "terminal", { resourceKind: "terminal", resourceId: "private-key" })
  const project = { ...navigation.projects[0], name: "Private repo", repoUrl: "private-url" }
  const page = {
    ...navigation,
    projects: [project],
    panes: [browser, file, shell, ...navigation.panes]
  }
  const scope = archiveScope(info, page, workspaceId, false)
  assert.doesNotMatch(JSON.stringify(scope), /private|native-thread|gpt-5|codex|account/i)

  const replacement = { ...info, machineId: "new-machine" }
  assert.notDeepEqual(archiveScope(replacement, page, workspaceId, false), scope)
  for (const [table, changes] of Object.entries({
    projects: [
      { name: "Renamed" },
      { createdAt: before },
      { locations: [{ ...project.locations[0], id: "new-location" }] }
    ],
    workspaces: [{ name: "Renamed" }, { updatedAt: later }, { mainSessionId: undefined }],
    checkouts: [{ createdAt: before }, { updatedAt: later }],
    sessions: [
      { createdAt: before },
      { updatedAt: later },
      { title: "Renamed" },
      { agentSessionId: "new-thread" },
      { harnessAccountId: "new-account" }
    ],
    panes: [{ createdAt: before }, { revision: 2 }, { metadata: "{}" }, { position: "p" }]
  })) {
    for (const change of changes) {
      const fresh = replaceFirst(page, table, change)
      assert.notDeepEqual(archiveScope(info, fresh, workspaceId, false), scope, table)
    }
  }
})
