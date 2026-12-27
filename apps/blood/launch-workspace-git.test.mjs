import assert from "node:assert/strict"
import { test } from "node:test"

import { chat, createdAt, later, sessionId, setSession } from "./delivery-fixture.mjs"
import {
  inspectWorkspace,
  verifyOpening,
  verifyWorkspace,
  workspaceBody
} from "./launch-workspace.mjs"

const workspaceId = "34e63cf6-85b5-48aa-8ba8-23bd5d1f7c1c"
const source = "/projects/Project + Tests"
const path = "/worktrees.noindex/project/apple-pie"
const branch = "codevisor/apple-pie"
const title = "Check the build"

function plan() {
  return {
    server: "local",
    project: "project",
    name: "Project",
    scratch: false,
    source,
    sourceIdentity: [1n, 2n, 3n],
    path,
    identity: [1n, 4n, 5n],
    worktree: {
      id: "tree",
      projectId: "project",
      serverId: "local",
      name: "apple-pie",
      path,
      branch,
      createdAt
    },
    workspace: workspaceId,
    session: sessionId,
    harness: "codex",
    config: { model: "large" },
    text: "Check the build\nReport failures"
  }
}

test("only the checkout name and root enter the deferred workspace request", () => {
  assert.deepEqual(workspaceBody(plan()), {
    workspace: {
      id: workspaceId,
      projectId: "project",
      name: "apple-pie",
      hasCustomName: false,
      rootDirectory: path
    },
    session: {
      id: sessionId,
      projectId: "project",
      workspaceId,
      harnessId: "codex",
      worktreeName: "apple-pie",
      title,
      deferAgentSession: true,
      origin: "codevisor",
      configSelections: { model: "large" }
    },
    pane: { id: sessionId, title }
  })
})

test("an incomplete or unrelated worktree cannot become a project directory launch", () => {
  const request = plan()
  for (const change of [
    { source: undefined },
    { source: { path: source } },
    { source: "relative" },
    { source: path },
    { scratch: true },
    { path: "/elsewhere/apple-pie" },
    { worktree: undefined },
    { worktree: null },
    { worktree: { ...request.worktree, projectId: "PROJECT" } },
    { worktree: { ...request.worktree, serverId: "remote" } },
    { worktree: { ...request.worktree, name: "other" } }
  ]) {
    assert.throws(() => workspaceBody({ ...request, ...change }), Error, JSON.stringify(change))
  }
})

test("a placeholder chat keeps the worktree name even when Git has not reported a head", () => {
  const { request, response } = opening()
  request.text = "New Chat"
  response.session.title = "New Chat"
  response.pane.title = "New Chat"
  response.workspace.name = "apple-pie"
  assert.equal(verifyWorkspace(request, response), undefined)

  response.workspace.name = request.name
  assert.throws(() => verifyWorkspace(request, response))
})

test("the creation reply binds only the session to the exact worktree name", () => {
  for (const [part, changes] of Object.entries({
    workspace: [
      { rootDirectory: source },
      { worktreeName: "apple-pie" },
      { git: { branch: "main" } }
    ],
    session: [
      { cwd: source },
      { worktreeName: undefined },
      { worktreeName: "Apple-Pie" },
      { worktreeId: "tree" }
    ],
    pane: [{ worktreeId: "tree" }, { worktreeName: "apple-pie" }]
  })) {
    for (const change of changes) {
      const { request, response } = opening()
      Object.assign(response[part], change)
      assert.throws(() => verifyWorkspace(request, response), Error, part + JSON.stringify(change))
    }
  }
})

test("a new checkout may appear at creation while the registered project stays put", () => {
  const { request, navigation, response, checkout } = opening()
  const before = { ...navigation, workspaces: [], sessions: [], panes: [], checkouts: [] }
  before.checkouts.push({
    id: "original",
    projectId: "project",
    serverId: "local",
    path: source,
    createdAt,
    git: { branch: "main" }
  })
  assert.deepEqual(inspectWorkspace(request, before), { kind: "absent", checkout: undefined })

  const identity = { id: "checkout", createdAt: later }
  before.checkouts.push(checkout)
  assert.deepEqual(inspectWorkspace(request, before), { kind: "absent", checkout: identity })
  navigation.checkouts.push({ ...checkout, id: "old", retiredAt: later })
  navigation.checkouts.push({ ...checkout, id: "elsewhere", serverId: "other" })
  navigation.checkouts.push({
    ...checkout,
    id: "sibling",
    projectId: "sibling",
    worktreeId: "another",
    path: "/trees/sibling/apple-pie"
  })
  response.workspace.git = { branch, pullRequest: null }
  checkout.git = { branch }
  assert.deepEqual(inspectWorkspace(request, navigation), {
    kind: "existing",
    chat: response,
    checkout: identity
  })
})

test("the registered local folder must still positively identify a Git project", () => {
  for (const change of [
    { folderPath: path },
    { folderPath: "/moved" },
    { isGitRepository: undefined },
    { isGitRepository: false },
    { isGitRepository: "true" }
  ]) {
    const { request, navigation } = opening()
    Object.assign(navigation.projects[0].locations[0], change)
    const before = { ...navigation, workspaces: [], sessions: [], panes: [], checkouts: [] }
    assert.throws(() => inspectWorkspace(request, before), Error, JSON.stringify(change))
  }
})

test("a recovered chat must point to the prepared, active checkout and its reported branch", () => {
  for (const change of [
    { id: "CHECKOUT" },
    { path: source },
    { serverId: "remote" },
    { projectId: "another" },
    { retiredAt: later },
    { worktreeId: undefined },
    { worktreeId: "TREE" },
    { worktreeName: undefined },
    { worktreeName: "another" },
    { git: { branch: "main" } },
    { git: { branch: null, detachedHead: "abc123" } },
    { git: { branch, detachedHead: "abc123" } },
    { git: {} }
  ]) {
    const { request, navigation, checkout } = opening()
    Object.assign(checkout, change)
    assert.throws(() => inspectWorkspace(request, navigation), Error, JSON.stringify(change))
  }
})

test("a second live claim on the path, worktree ID or worktree name blocks recovery", () => {
  for (const claim of [
    { id: "CHECKOUT" },
    { path },
    { worktreeId: "TREE" },
    { worktreeName: "apple-pie", projectId: "PROJECT" }
  ]) {
    const { request, navigation } = opening()
    navigation.checkouts.push({
      id: "other",
      path: "/other",
      serverId: "local",
      projectId: "project",
      worktreeId: "other-tree",
      worktreeName: "other",
      createdAt,
      ...claim
    })
    assert.throws(() => inspectWorkspace(request, navigation), Error, JSON.stringify(claim))
  }
})

test("a live worktree claim at a different path cannot establish absence", () => {
  const { request, navigation, checkout } = opening()
  const before = { ...navigation, workspaces: [], sessions: [], panes: [] }
  checkout.path = "/elsewhere/apple-pie"
  assert.throws(() => inspectWorkspace(request, before))
})

test("an idle opening accepts completed worktree and project setup in either order", () => {
  const { request, navigation, detail } = opening()
  const project = projectSetup()
  const tree = treeSetup()
  tree.resource = { itemId: "setup:tree", entryKey: "worktree.setup" }
  for (const activities of [[], [tree], [project], [project, tree], [tree, project]]) {
    detail.setupActivities = activities
    assert.equal(verifyOpening(request, navigation, detail, []), undefined)
  }
})

test("a setup record must uniquely identify the trusted project or worktree", () => {
  const { request, navigation, detail } = opening()
  const project = projectSetup()
  const tree = treeSetup()
  for (const activities of [
    [tree, tree],
    [project, project],
    [{ ...project, folderPath: path }],
    [{ ...project, worktreeId: "tree" }],
    [{ ...tree, kind: "sandbox.restore", id: "sandbox.restore:tree" }],
    [{ ...tree, state: "started" }],
    [{ ...tree, projectId: "another" }],
    [{ ...tree, subjectId: sessionId, id: "worktree.setup:" + sessionId }],
    [{ ...tree, worktreeId: "other" }],
    [{ ...tree, name: "apple" }],
    [{ ...tree, branch: "main" }],
    [{ ...tree, id: "worktree.setup:other" }],
    [{ ...tree, resource: { itemId: "setup:other", entryKey: "worktree.setup" } }],
    [project, { ...tree, path: source }]
  ]) {
    detail.setupActivities = activities
    assert.throws(
      () => verifyOpening(request, navigation, detail, []),
      /setup activity/,
      JSON.stringify(activities)
    )
  }
})

function opening() {
  const page = chat(path)
  const { navigation, detail } = page
  const [workspace] = navigation.workspaces
  const [pane] = navigation.panes
  const [checkout] = navigation.checkouts
  const [location] = navigation.projects[0].locations
  Object.assign(location, { folderPath: source, isGitRepository: true })
  Object.assign(workspace, { id: workspaceId, name: title, handle: "apple-pie" })
  Object.assign(pane, { id: sessionId, workspaceId, title })
  Object.assign(checkout, { createdAt: later, worktreeId: "tree", worktreeName: "apple-pie" })
  setSession(page, {
    workspaceId,
    title,
    agentSessionId: "",
    worktreeName: "apple-pie",
    configSelections: { model: "large" }
  })
  Object.assign(detail, { items: [], conversation: [], stateUpdates: [] })
  const response = { workspace, pane, session: navigation.sessions[0] }
  return { request: plan(), navigation, detail, response, checkout }
}

function projectSetup() {
  return {
    kind: "project.setup",
    state: "completed",
    subjectId: "project",
    projectId: "project",
    folderPath: source
  }
}

function treeSetup() {
  return {
    id: "worktree.setup:tree",
    kind: "worktree.setup",
    state: "completed",
    subjectId: "tree",
    projectId: "project",
    worktreeId: "tree",
    name: "apple-pie",
    branch,
    createdAt: later
  }
}
