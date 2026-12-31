import assert from "node:assert/strict"
import { realpathSync } from "node:fs"
import { basename, join } from "node:path"
import { test } from "node:test"

import { chat, createdAt, later, sessionId } from "./delivery-fixture.mjs"
import { checkoutIdentity } from "./delivery-rules.mjs"
import { verifyProject } from "./launch-project.mjs"
import { sideDestination, verifySideDestination } from "./side-destination.mjs"
import { sideTargets, ChangedOwner } from "./side-targets.mjs"
import { workspaceTabLimit } from "./workspaces.mjs"

const server = "local"
const workspace = "workspace"
const path = realpathSync.native(import.meta.dirname)
const source = realpathSync.native(join(path, "..", "server"))
const name = basename(path)

async function lostRegistration() {
  throw new Error("Lost registration reply")
}

function listing() {
  return chat(path).navigation
}

function managed() {
  const navigation = listing()
  const [location] = navigation.projects[0].locations
  Object.assign(location, { folderPath: source, isGitRepository: true })
  Object.assign(navigation.checkouts[0], { worktreeId: "tree", worktreeName: name })
  navigation.sessions[0].worktreeName = name
  return navigation
}

function registeredTree() {
  return {
    id: "tree",
    name,
    path,
    serverId: server,
    projectId: "project",
    createdAt: later,
    branch: "codevisor/" + name
  }
}

function destination(navigation) {
  return sideDestination(server, navigation, workspace)
}

function addChat(navigation, id) {
  const { sessions, panes } = listing()
  const { worktreeName } = navigation.checkouts[0]
  const side = { ...sessions[0], id, agentSessionId: "", createdBy: "user", createdAt: later }
  if (worktreeName) side.worktreeName = worktreeName
  navigation.sessions.unshift(side)
  navigation.panes.unshift({ ...panes[0], id, resourceId: id, createdAt: later })
}

function rejectChanges(navigation, table, changes) {
  for (const fields of changes) {
    const fresh = structuredClone(navigation)
    Object.assign(fresh[table][0], fields)
    assert.throws(() => destination(fresh), Error, table + " " + JSON.stringify(fields))
  }
}

test("project and existing scratch destinations work with verifyProject", async () => {
  for (const scratch of [false, true]) {
    const navigation = listing()
    if (scratch) navigation.projects[0].isScratch = true
    const before = structuredClone(navigation)
    const target = destination(navigation)

    assert.partialDeepStrictEqual(target, {
      server,
      workspace,
      project: "project",
      name: "Project",
      scratch,
      created: createdAt,
      location: "location",
      registered: createdAt,
      path,
      identity: checkoutIdentity(path),
      checkout: "checkout",
      main: sessionId
    })
    assert.equal(target.worktree, undefined)
    assert.equal(target.source, undefined)
    assert.equal(verifyProject(target, before.projects), undefined)
    assert.equal(await verifySideDestination(target, before, assert.fail), undefined)
    assert.deepEqual(navigation, before)
  }
})

test("a busy main keeps its identity across renames, activity and new side chats", async () => {
  const navigation = listing()
  const [main] = navigation.sessions
  const [pane] = navigation.panes
  Object.assign(main, {
    sidebarState: "inProgress",
    workingStartedAt: createdAt,
    createdBy: "user"
  })
  pane.resourceServerId = server
  addChat(navigation, "older-side")
  navigation.panes.unshift({
    id: "shell",
    workspaceId: workspace,
    providerId: "codevisor",
    paneType: "terminal",
    resourceKind: "terminal",
    resourceId: "shell",
    terminalActivity: "working",
    createdAt,
    revision: 1
  })
  const target = destination(navigation)
  assert.equal(target.main, sessionId)

  const fresh = structuredClone(navigation)
  fresh.eventCursor++
  Object.assign(fresh.workspaces[0], { name: "Renamed", hasCustomName: true, updatedAt: later })
  Object.assign(fresh.sessions.at(-1), {
    title: "Renamed",
    sidebarState: "waitingForUser",
    actionRequired: true,
    updatedAt: later,
    unreadCount: 1
  })
  Object.assign(fresh.panes.at(-1), { title: "Renamed", revision: 2, updatedAt: later })
  addChat(fresh, "new-side")
  assert.deepEqual(destination(fresh), target)
  await verifySideDestination(target, fresh, assert.fail)

  fresh.workspaces[0].mainSessionId = "new-side"
  await assert.rejects(verifySideDestination(target, fresh, assert.fail), /changed/)
})

test("a user fork can share the same checkout with its source workspace", () => {
  const navigation = listing()
  const [main] = navigation.sessions
  const [pane] = navigation.panes
  const original = { ...main, id: "original", workspaceId: "first", agentSessionId: "initial" }
  navigation.sessions.push(original)
  navigation.panes.push({ ...pane, id: "first-pane", resourceId: "original", workspaceId: "first" })
  navigation.workspaces.push({
    ...navigation.workspaces[0],
    id: "first",
    handle: "first",
    mainSessionId: "original"
  })
  Object.assign(main, {
    createdBy: "user",
    forkedFromAgentId: original.id,
    forkedFromAgentMachineId: server
  })
  delete pane.checkoutId
  assert.equal(destination(navigation).main, sessionId)
})

test("an existing side chat cannot stand in for a missing main session or pane", () => {
  const navigation = listing()
  addChat(navigation, "side")
  for (const table of ["sessions", "panes"]) {
    assert.throws(() => destination({ ...navigation, [table]: navigation[table].slice(0, 1) }))
  }
  rejectChanges(navigation, "workspaces", [
    { mainSessionId: undefined },
    { mainSessionId: sessionId.toUpperCase() },
    { mainSessionId: "missing" }
  ])
})

test("two owners of the same main chat, pane or local directory are ambiguous", () => {
  const navigation = listing()
  const [owner] = navigation.workspaces
  const [pane] = navigation.panes
  const [checkout] = navigation.checkouts
  const other = { ...owner, id: "other", mainSessionId: sessionId.toUpperCase() }
  const claim = { ...pane, id: "alias", workspaceId: "other", resourceId: sessionId.toUpperCase() }
  assert.throws(() => destination({ ...navigation, workspaces: [owner, other] }))
  assert.throws(() => destination({ ...navigation, panes: [pane, claim] }))
  for (const change of [{ projectId: "other" }, { serverId: "LOCAL" }, { retiredAt: "bad" }]) {
    const alias = { ...checkout, id: "alias", ...change }
    assert.throws(() => destination({ ...navigation, checkouts: [checkout, alias] }))
  }
})

test("only a complete snapshot with an exact local workspace can identify the destination", () => {
  const navigation = listing()
  assert.throws(() => sideDestination("remote", navigation, workspace))
  assert.throws(() => sideDestination(server, navigation, "WORKSPACE"))
  for (const fields of [{ deleted: [] }, { eventCursor: -1 }, { eventCursor: undefined }]) {
    assert.throws(() => destination({ ...navigation, ...fields }))
  }
  const unrelated = {
    projects: { locations: [] },
    workspaces: { mainSessionId: "different" },
    sessions: { workspaceId: "other" },
    panes: { resourceId: "different" },
    checkouts: { path: source, retiredAt: later }
  }
  for (const [table, fields] of Object.entries(unrelated)) {
    const [row] = navigation[table]
    const alias = { ...row, ...fields, id: row.id.toUpperCase() }
    assert.throws(() => destination({ ...navigation, [table]: undefined }))
    assert.throws(() => destination({ ...navigation, [table]: [row, alias] }))
  }
})

test("creation timestamps distinguish replacements reusing the same IDs", async () => {
  const navigation = listing()
  const target = destination(navigation)
  for (const owner of ["projects", "locations", "workspaces", "sessions", "panes", "checkouts"]) {
    const fresh = structuredClone(navigation)
    const rows = owner === "locations" ? fresh.projects[0].locations : fresh[owner]
    for (const time of [undefined, "2026-02-29T12:00:00Z", "unknown"]) {
      rows[0].createdAt = time
      assert.throws(() => destination(fresh), Error, owner)
    }
    rows[0].createdAt = later
    await assert.rejects(verifySideDestination(target, fresh, assert.fail), /changed/, owner)
  }
  const fresh = structuredClone(navigation)
  fresh.panes[0].id = "replacement-pane"
  await assert.rejects(verifySideDestination(target, fresh, assert.fail), /changed/)
})

test("the workspace, project and checkout must agree on a live local registration", () => {
  const navigation = listing()
  rejectChanges(navigation, "workspaces", [
    { isArchived: true },
    { isArchived: undefined },
    { archivedAt: later },
    { serverId: "remote" },
    { projectId: "PROJECT" },
    { defaultCheckoutId: undefined },
    { defaultCheckoutId: "CHECKOUT" },
    { rootDirectory: source }
  ])
  rejectChanges(navigation, "checkouts", [
    { serverId: "remote" },
    { projectId: "other" },
    { path: source },
    { retiredAt: later },
    { worktreeName: name },
    { worktreeId: "tree" }
  ])
  const [location] = navigation.projects[0].locations
  rejectChanges(navigation, "projects", [
    { serverId: "remote" },
    { locations: [] },
    { locations: [{ ...location, projectId: "other" }] },
    { locations: [{ ...location, serverId: "remote" }] },
    { locations: [{ ...location, folderPath: source }] },
    { locations: [{ ...location, deletedAt: later }] },
    { locations: [location, { ...location, id: "duplicate", serverId: "LOCAL" }] }
  ])
  const other = { ...location, id: "alias", projectId: "other" }
  navigation.projects.push({ id: "other", locations: [other] })
  assert.throws(() => destination(navigation))
})

test("the actual user chat and its Codevisor pane must agree with the workspace checkout", () => {
  const navigation = listing()
  rejectChanges(navigation, "sessions", [
    { projectId: "other" },
    { serverId: "remote" },
    { workspaceId: "other" },
    { checkoutId: "other" },
    { checkoutId: undefined },
    { cwd: source },
    { worktreeName: name },
    { isDetached: true },
    { origin: "imported" },
    { createdBy: "agent" },
    { createdByAgentId: "parent" },
    { createdByAgentMachineId: "remote" },
    { forkedFromAgentId: "parent" },
    { createdBy: "user", forkedFromAgentId: "parent", forkedFromAgentMachineId: "remote" },
    { worktreeId: "tree" },
    { latestBotMessage: { text: "Hello", attachmentNames: [] } }
  ])
  rejectChanges(navigation, "panes", [
    { workspaceId: "other" },
    { projectId: "other" },
    { serverId: "remote" },
    { providerId: "plugin" },
    { paneType: "file" },
    { resourceKind: "terminal" },
    { resourceId: sessionId.toUpperCase() },
    { resourceServerId: "remote" },
    { checkoutId: "other" }
  ])
})

test("bot homes, disabled owners and sandbox or restored chats cannot host side chats", () => {
  const navigation = listing()
  for (const table of ["projects", "workspaces", "sessions", "panes", "checkouts"]) {
    rejectChanges(navigation, table, [
      { isBot: true },
      { blocked: true },
      { isArchived: true },
      { deletedAt: later }
    ])
  }
  rejectChanges(navigation, "workspaces", [
    { labels: { "codevisor-sandbox": "box" } },
    { labels: { "codevisor-sandbox-restore": "box" } },
    { labels: { "codevisor-runner": "machine" } }
  ])
  rejectChanges(navigation, "sessions", [{ labels: { "codevisor-restored-agent-session": "id" } }])
})

test("a managed worktree retains both directories and checks its registration", async () => {
  const navigation = managed()
  const target = destination(navigation)
  assert.partialDeepStrictEqual(target, {
    path,
    identity: checkoutIdentity(path),
    source,
    sourceIdentity: checkoutIdentity(source),
    worktree: { id: "tree", name, path, serverId: server, projectId: "project" }
  })
  assert.equal(verifyProject(target, navigation.projects), undefined)

  const fresh = structuredClone(navigation)
  addChat(fresh, "side")
  const [checkout] = fresh.checkouts
  fresh.checkouts.push({ ...chat(source).navigation.checkouts[0], id: "source" })
  fresh.checkouts.push({ ...checkout, id: "retired", retiredAt: later })
  fresh.checkouts.push({ ...checkout, id: "foreign", serverId: "remote" })
  const branch = "feature/registered"
  const reads = []
  const get = async (route) => {
    reads.push(route)
    return [{ ...registeredTree(), branch }]
  }
  assert.deepEqual(await verifySideDestination(target, fresh, get), { ...registeredTree(), branch })
  assert.deepEqual(reads, ["projects/project/worktrees"])
})

test("a managed worktree needs a distinct source, exact name and unique live checkout", () => {
  const navigation = managed()
  const [location] = navigation.projects[0].locations
  rejectChanges(navigation, "projects", [
    { isScratch: true },
    { locations: [{ ...location, isGitRepository: false }] },
    { locations: [{ ...location, folderPath: path }] }
  ])
  rejectChanges(navigation, "sessions", [{ worktreeName: undefined }, { worktreeName: "other" }])
  rejectChanges(navigation, "checkouts", [
    { worktreeId: undefined },
    { worktreeName: "other" },
    { worktreeName: undefined }
  ])
  const [checkout] = navigation.checkouts
  const other = {
    ...checkout,
    id: "other",
    worktreeId: "other",
    worktreeName: "other",
    path: join(source, "other")
  }
  for (const claim of [{ worktreeId: "TREE" }, { worktreeName: name }]) {
    const checkouts = [checkout, { ...other, ...claim }]
    assert.throws(() => destination({ ...navigation, checkouts }))
  }
  const [original] = chat(source).navigation.checkouts
  navigation.checkouts.push({ ...original, id: "source", projectId: "other" })
  assert.throws(() => destination(navigation))
})

test("worktree verification requires one matching registration from a successful GET", async () => {
  const navigation = managed()
  const target = destination(navigation)
  const tree = registeredTree()
  const other = { ...tree, name: "other", path: source, id: "other" }
  for (const rows of [
    undefined,
    [],
    [null],
    [{ ...tree, id: "other" }],
    [{ ...tree, projectId: "other" }],
    [{ ...tree, serverId: "remote" }],
    [{ ...tree, path: source }],
    [{ ...tree, name: "other" }],
    [{ ...tree, createdAt: undefined }],
    [{ ...tree, branch: "" }],
    [{ ...tree, retiredAt: later }],
    [tree, { ...other, id: "TREE" }],
    [tree, { ...other, name }],
    [tree, { ...other, path }]
  ]) {
    await assert.rejects(verifySideDestination(target, navigation, async () => rows))
  }
  await assert.rejects(
    verifySideDestination(target, navigation, lostRegistration),
    /Lost registration reply/
  )
})

test("canonical directories and both original filesystem identities are mandatory", async () => {
  assert.throws(() => destination(chat(path + "/.").navigation))
  assert.throws(() => destination(chat(import.meta.filename).navigation))
  const navigation = managed()
  const target = destination(navigation)
  for (const change of [{ identity: target.sourceIdentity }, { sourceIdentity: target.identity }]) {
    const replaced = { ...target, ...change }
    await assert.rejects(verifySideDestination(replaced, navigation, assert.fail), /changed/)
  }
})

test("filling the last tab keeps the side destination valid for existing chats only", async () => {
  const navigation = listing()
  const sides = sideTargets(server, lostRegistration)
  const row = { id: workspace, home: { id: sessionId, folder: "files" }, tabs: [] }
  sides.register(row, navigation)
  const key = { workspace, project: row.side_project }
  const owner = sides.lookup(key)
  for (let i = 0; i < workspaceTabLimit; i++) {
    const id = "chat-" + i
    addChat(navigation, id)
    row.tabs.push({ id })
  }
  sides.stage([row], navigation)()
  assert.equal(row.side_project, undefined)
  assert.equal(sides.lookup(key), owner)
  await sides.verify(owner, navigation)
  assert.throws(() => sides.requireRoom(owner, navigation), ChangedOwner)
  row.archived = true
  sides.stage([row], navigation)()
  await assert.rejects(sides.verify(owner, navigation), ChangedOwner)
})
