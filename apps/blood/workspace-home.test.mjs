import assert from "node:assert/strict"
import { join, resolve } from "node:path"
import { test } from "node:test"

import { chat, createdAt, later, sessionId } from "./delivery-fixture.mjs"
import { projectNavigation, verifyTab } from "./worktree.mjs"

const info = { id: "local" }

function withDraft() {
  const { navigation, expected } = chat(resolve("/project"))
  const [pane] = navigation.panes
  pane.position = "d"
  navigation.panes.push({
    ...pane,
    id: "z-pane",
    position: "b",
    resourceServerId: "local",
    resourceId: "draft"
  })
  navigation.sessions.push({
    ...navigation.sessions[0],
    id: "draft",
    agentSessionId: "",
    title: "Next chat"
  })
  return { navigation, expected: { ...expected, paneCreated: pane.createdAt } }
}

function terminal(id, position) {
  return { id, position, workspaceId: "workspace", providerId: "codevisor", paneType: "terminal" }
}

test("without a main, the first eligible chat in pane order becomes home once", () => {
  const { navigation, expected } = withDraft()
  delete navigation.workspaces[0].mainSessionId
  navigation.panes.push(
    {
      id: "notes",
      workspaceId: "workspace",
      providerId: "codevisor",
      paneType: "file",
      resourceKind: "file",
      resourceId: join(expected.root, "notes.md"),
      createdAt,
      position: "c"
    },
    terminal("shell", "a")
  )
  const before = structuredClone(navigation)
  const { workspaces, routes } = projectNavigation(info, navigation)
  const [workspace] = workspaces
  assert.deepEqual(workspace.home, { id: "draft", title: "Next chat", harness: "codex" })
  assert.deepEqual(
    workspace.tabs.map((tab) => tab.id),
    ["terminal:shell", "file:notes", sessionId]
  )
  assert.deepEqual(routes.get("draft"), { ...expected, id: "draft", pane: "z-pane" })
  assert.deepEqual(routes.get(sessionId), expected)
  assert.equal(routes.get("file:notes").pane, "notes")
  assert.deepEqual(navigation, before)
})

test("a supported main still wins after the side tabs fill up", () => {
  const { navigation, expected } = withDraft()
  const tabLimit = 64
  for (let i = 0; i < tabLimit; i++) navigation.panes.push(terminal("shell-" + i, "c"))

  const { workspaces, routes } = projectNavigation(info, navigation)
  const [workspace] = workspaces
  assert.equal(workspace.home.id, sessionId)
  assert.equal(workspace.tabs.length, tabLimit)
  assert.equal(workspace.tabs[0].id, "draft")
  assert.deepEqual(routes.get(sessionId), expected)
})

test("a missing, unsupported or ambiguous main leaves the next eligible chat as home", () => {
  const { navigation } = withDraft()
  const [main, draft] = navigation.sessions
  const [pane, other] = navigation.panes
  pane.position = "a"
  const cases = {
    "closed pane": { panes: [other] },
    "unknown session": { sessions: [draft] },
    "archived session": { sessions: [{ ...main, archivedAt: later }, draft] },
    "duplicate session": { sessions: [main, { ...main, id: sessionId.toUpperCase() }, draft] },
    "guest pane": { panes: [{ ...pane, resourceServerId: "guest" }, other] },
    "plugin pane": { panes: [{ ...pane, providerId: "plugin" }, other] },
    "duplicate pane": { panes: [pane, { ...pane, id: pane.id.toUpperCase() }, other] },
    "two panes for one session": { panes: [pane, { ...pane, id: "another" }, other] }
  }
  for (const [reason, change] of Object.entries(cases)) {
    const { workspaces, routes } = projectNavigation(info, { ...navigation, ...change })
    assert.equal(workspaces[0].home?.id, "draft", reason)
    assert.deepEqual(workspaces[0].tabs, [], reason)
    assert.deepEqual([...routes.keys()], ["draft"], reason)
  }
})

test("a stale main ID cannot borrow a route from another workspace", () => {
  const { navigation } = withDraft()
  const [workspace] = navigation.workspaces
  navigation.workspaces.push({ ...workspace, id: "owner", sidebarPosition: "a" })
  navigation.panes[0].workspaceId = "owner"
  navigation.sessions[0].workspaceId = "owner"

  const { workspaces, routes } = projectNavigation(info, navigation)
  assert.deepEqual(
    workspaces.map((w) => [w.id, w.home?.id]),
    [
      ["owner", sessionId],
      ["workspace", "draft"]
    ]
  )
  assert.equal(routes.get(sessionId).workspaceId, "owner")
  assert.equal(routes.get("draft").workspaceId, "workspace")
})

test("matching IDs cannot turn a terminal or an unknown session into a home", () => {
  const { navigation } = chat()
  const shell = { ...terminal(sessionId, "a"), resourceKind: "terminal", resourceId: sessionId }
  const unknown = { ...navigation.panes[0], id: "missing", resourceId: "missing" }
  const { workspaces, routes } = projectNavigation(info, { ...navigation, panes: [shell, unknown] })
  assert.equal(workspaces[0].home, null)
  assert.deepEqual(
    workspaces[0].tabs.map((tab) => tab.id),
    ["terminal:" + sessionId]
  )
  assert.equal(routes.size, 0)
})

test("a change of home preserves chat identity but stale or ambiguous routes fail", () => {
  const { navigation } = withDraft()
  const withoutMain = structuredClone(navigation)
  delete withoutMain.workspaces[0].mainSessionId
  const initial = projectNavigation(info, withoutMain)
  const id = initial.workspaces[0].home.id
  const expected = initial.routes.get(id)

  const fresh = projectNavigation(info, navigation)
  assert.equal(fresh.workspaces[0].tabs[0].id, id)
  verifyTab(expected, fresh.routes.get(id))

  const [main, pane] = navigation.panes
  const [session, draft] = navigation.sessions
  for (const change of [
    { panes: [main, { ...pane, id: "replacement" }] },
    { panes: [main, pane, { ...pane, id: "other", resourceId: id.toUpperCase() }] },
    { sessions: [session, { ...draft, createdAt: later }] },
    { workspaces: [{ ...navigation.workspaces[0], createdAt: later }] },
    { checkouts: [{ ...navigation.checkouts[0], createdAt: later }] }
  ]) {
    const next = projectNavigation(info, { ...navigation, ...change })
    assert.throws(() => verifyTab(expected, next.routes.get(id)), /no longer available/)
  }
})
