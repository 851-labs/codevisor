import assert from "node:assert/strict"
import { test } from "node:test"

import { archiveViews } from "./archives.mjs"
import { chat, later, sessionId } from "./delivery-fixture.mjs"
import { projectNavigation } from "./workspaces.mjs"

const info = { kind: "local", id: "local", machineId: "mac" }
const workspace = {
  id: "workspace",
  name: "Workspace",
  project: "Project",
  handle: "workspace",
  home: { id: sessionId, title: "Main", harness: "codex" },
  tabs: []
}
const pullRequest = {
  number: 42,
  state: "open",
  isDraft: true,
  checks: "pending",
  title: "Private title",
  url: "https://private.invalid/repo/pull/42",
  extra: "/private/repository"
}
const badge = { number: 42, state: "open", draft: true, checks: "pending" }

test("workspace Git keeps routes intact and exposes only the head and badge", () => {
  const { navigation, expected } = listing()
  navigation.workspaces[0].git = {
    branch: "feature/search",
    detachedHead: "cafe",
    pullRequest,
    path: "/private/repository"
  }
  navigation.checkouts[0].git = { branch: "old" }
  const before = structuredClone(navigation)

  const { workspaces, routes } = projectNavigation(info, navigation)
  assert.deepEqual(workspaces, [{ ...workspace, branch: "feature/search", pull_request: badge }])
  assert.deepEqual(
    [...routes.values()],
    [{ ...expected, paneCreated: navigation.panes[0].createdAt }]
  )
  assert.deepEqual(navigation, before)
})

test("only an unreported workspace can inherit Git from its default checkout", () => {
  const { navigation } = listing()
  const [checkout] = navigation.checkouts
  checkout.git = { branch: "main", pullRequest }
  navigation.checkouts.unshift({ ...checkout, id: "side", path: "/other", git: { branch: "side" } })
  navigation.panes[0].checkoutId = "side"
  Object.assign(navigation.sessions[0], { checkoutId: "side", cwd: "/other" })

  assert.deepEqual(row(navigation), { ...workspace, branch: "main", pull_request: badge })
  navigation.workspaces[0].git = { branch: "new" }
  assert.deepEqual(row(navigation), { ...workspace, branch: "new" })
  navigation.workspaces[0].git = { branch: null, pullRequest }
  assert.deepEqual(row(navigation), { ...workspace, pull_request: badge })
  for (const git of [{ branch: null, pullRequest: null }, {}, false, [], { branch: "/private" }]) {
    navigation.workspaces[0].git = git
    assert.deepEqual(row(navigation), workspace)
  }
})

test("a workspace without a default can only show its own embedded Git", () => {
  const { navigation } = listing()
  delete navigation.workspaces[0].defaultCheckoutId
  navigation.checkouts[0].git = { branch: "side", pullRequest }
  assert.deepEqual(row(navigation), workspace)

  navigation.workspaces[0].git = { branch: "main" }
  assert.deepEqual(row(navigation), { ...workspace, branch: "main" })
})

test("the head label accepts only a safe branch or a bounded hexadecimal detached commit", () => {
  const { navigation } = listing()
  for (const [git, branch] of [
    [{ branch: null, detachedHead: "e6a622bef" }, "e6a622bef (detached)"],
    [{ branch: " bad ", detachedHead: "aBcD" }, "aBcD (detached)"],
    [{ detachedHead: "a".repeat(64) }, "a".repeat(64) + " (detached)"],
    [{ branch: "topic/" + sessionId }, "topic/…"],
    [{ branch: "a".repeat(300) }, "a".repeat(256)]
  ]) {
    navigation.workspaces[0].git = git
    assert.deepEqual(row(navigation), { ...workspace, branch })
  }

  for (const detachedHead of [1234, "abc", "abcdefg", "a".repeat(65), "dead\nbeef"]) {
    navigation.workspaces[0].git = { detachedHead }
    assert.deepEqual(row(navigation), workspace)
  }
})

test("invalid branch data cannot leak paths, credentials or markup into the row", () => {
  const { navigation } = listing()
  for (const branch of [
    42,
    ["main"],
    "",
    "new\nbranch",
    "topic\u202e/path",
    "/private/path",
    "C:\\private\\path",
    "~/checkout",
    "topic/../checkout",
    "path=/private/checkout",
    "https://private.invalid/repo",
    "token=hidden",
    "<codevisor-event>"
  ]) {
    navigation.workspaces[0].git = { branch }
    assert.deepEqual(row(navigation), workspace, String(branch))
  }
})

test("PR state, draft and checks remain independent and legacy checks default to none", () => {
  const { navigation } = listing()
  for (const [state, draft, checks, expected] of [
    ["open", false, "passing", "passing"],
    ["open", true, "failing", "failing"],
    ["closed", true, "pending", "pending"],
    ["merged", false, "none", "none"],
    ["open", false, "future", "none"],
    ["open", true, null, "none"]
  ]) {
    const request = { number: 9, state, isDraft: draft, checks }
    navigation.workspaces[0].git = { pullRequest: request }
    const requestBadge = { number: 9, state, draft, checks: expected }
    assert.deepEqual(row(navigation), { ...workspace, pull_request: requestBadge })
  }

  navigation.workspaces[0].git = { pullRequest: { number: 7, state: "open" } }
  assert.deepEqual(row(navigation), {
    ...workspace,
    pull_request: { number: 7, state: "open", draft: false, checks: "none" }
  })
})

test("a malformed PR never creates a badge or hides a valid branch", () => {
  const { navigation } = listing()
  for (const value of [
    null,
    false,
    [],
    { number: 42 },
    { ...pullRequest, state: "draft" },
    { ...pullRequest, state: ["open"] },
    { ...pullRequest, isDraft: "false" },
    { ...pullRequest, isDraft: null },
    { ...pullRequest, checks: { state: "passing" } },
    { ...pullRequest, title: {} },
    { ...pullRequest, url: false },
    ...[0, -1, 3.5, "42", Number.MAX_SAFE_INTEGER + 1].map((number) => ({ ...pullRequest, number }))
  ]) {
    navigation.workspaces[0].git = { branch: "main", pullRequest: value }
    assert.deepEqual(row(navigation), { ...workspace, branch: "main" })
  }
})

test("a foreign or stale navigation owner cannot supply display metadata", () => {
  const { navigation } = listing()
  navigation.workspaces[0].git = { branch: "main", pullRequest }
  for (const change of [{ kind: "remote" }, { machineId: "invalid/id" }]) {
    assert.deepEqual(row(navigation, { ...info, ...change }), workspace)
  }
  for (const change of [
    { deleted: [] },
    { eventCursor: -1 },
    { machineId: "other" },
    { serverId: "remote" }
  ]) {
    assert.deepEqual(row({ ...navigation, ...change }), workspace)
  }

  const [project] = navigation.projects
  const [location] = project.locations
  for (const change of [
    { serverId: "remote" },
    { deletedAt: later },
    { locations: [{ ...location, isGitRepository: false }] },
    { locations: [{ ...location, folderPath: "/repo/../moved" }] },
    { locations: [{ ...location, projectId: "other" }] },
    { locations: [{ ...location, serverId: "other" }] },
    { locations: [location, { ...location, serverId: "LOCAL" }] }
  ]) {
    assert.deepEqual(row({ ...navigation, projects: [{ ...project, ...change }] }), workspace)
  }
})

test("only competing live local worktrees make a shared worktree identity ambiguous", () => {
  const { navigation } = listing()
  const [checkout] = navigation.checkouts
  Object.assign(checkout, { worktreeId: "tree", worktreeName: "iris", git: { branch: "topic" } })
  const other = { ...checkout, path: "/other", worktreeId: "TREE", worktreeName: "oak" }
  navigation.checkouts.push(
    { ...other, id: "remote", serverId: "remote" },
    { ...other, id: "old", retiredAt: later }
  )
  assert.deepEqual(row(navigation), { ...workspace, branch: "topic" })

  navigation.checkouts.push({ ...other, id: "local-other" })
  assert.deepEqual(row(navigation), workspace)
  Object.assign(navigation.checkouts.at(-1), { worktreeId: "another", worktreeName: "iris" })
  assert.deepEqual(row(navigation), workspace)
})

test("an invalid default suppresses both the checkout and the workspace copy of Git", () => {
  const { navigation } = listing()
  const [checkout] = navigation.checkouts
  checkout.git = { branch: "main", pullRequest }
  const replacement = { ...checkout, id: "other" }
  for (const checkouts of [
    [],
    [checkout, { ...checkout, id: "CHECKOUT", path: "/elsewhere" }],
    [checkout, replacement],
    [{ ...checkout, serverId: "other" }],
    [{ ...checkout, projectId: "other" }],
    [{ ...checkout, createdAt: "" }],
    [{ ...checkout, path: "/moved" }],
    [{ ...checkout, retiredAt: later }, replacement],
    [{ ...checkout, deletedAt: later }]
  ]) {
    for (const git of [undefined, checkout.git]) {
      navigation.workspaces[0].git = git
      assert.deepEqual(row({ ...navigation, checkouts }), workspace)
    }
  }
})

test("archives display their own embedded Git and never borrow a live checkout's Git", () => {
  const { navigation } = listing()
  const archived = { isArchived: true, archivedAt: later }
  Object.assign(navigation.workspaces[0], archived)
  Object.assign(navigation.sessions[0], archived)
  navigation.checkouts[0].git = { branch: "live", pullRequest }
  const initial = archiveViews(info, navigation)
  const [archive] = initial.workspaces
  assert.equal(archive.archived, true)
  assert.ok(!("branch" in archive))
  assert.ok(!("pull_request" in archive))

  navigation.workspaces[0].git = { detachedHead: "f00d", pullRequest }
  const refreshed = archiveViews(info, navigation)
  assert.deepEqual(refreshed.workspaces, [
    { ...archive, branch: "f00d (detached)", pull_request: badge }
  ])
  assert.deepEqual([...refreshed.routes.keys()], ["archive:pane"])
  assert.deepEqual(refreshed.routes, initial.routes)
})

function listing() {
  const page = chat()
  page.navigation.sessions[0].title = "Main"
  return page
}

function row(navigation, server = info) {
  return projectNavigation(server, navigation).workspaces[0]
}
