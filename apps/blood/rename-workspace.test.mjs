import assert from "node:assert/strict"
import { test } from "node:test"

import { chat, later, sessionId } from "./delivery-fixture.mjs"
import { workspaceRename } from "./rename-workspace.mjs"
import { groupedWorkspaces } from "./sections.mjs"
import { projectNavigation } from "./workspaces.mjs"

const rejected = { route: "@rename", ok: false }
const read = ["get", "navigation"]
const refresh = ["refresh", "workspace"]
const attempt = [read, ["patch", "workspace", "Garden"], refresh]

function request(fields = {}) {
  const body = { id: "workspace", before: "Workspace", name: "Garden", ...fields }
  return "@rename:" + JSON.stringify(body)
}

function success(name = "Garden", main = sessionId, key = "workspace") {
  return { route: "@rename", ok: true, key, name, main_session_id: main }
}

function grouped(info, listing) {
  const view = projectNavigation(info, listing)
  view.workspaces = groupedWorkspaces(view.workspaces)
  return view
}

function fixture(navigation = chat().navigation, options = {}) {
  const info = { id: "local", machineId: "mac", kind: "local" }
  const view = grouped(info, navigation)
  const calls = []
  const replies = {
    listing: navigation,
    saved: { ...navigation.workspaces[0], name: "Garden", hasCustomName: true }
  }
  const controller = workspaceRename({
    info,
    navigation,
    view,
    get(...args) {
      calls.push(["get", ...args])
      if (replies.listing instanceof Error) throw replies.listing
      return replies.listing
    },
    patch(...args) {
      calls.push(["patch", ...args])
      if (replies.saved instanceof Error) throw replies.saved
      return replies.saved
    },
    refresh(...args) {
      calls.push(["refresh", ...args])
    },
    ...options
  })
  return { ...controller, info, navigation, view, replies, calls }
}

test("renaming a helper needs no pin, checkout, harness or open main", async () => {
  const { navigation } = chat()
  const [main] = navigation.sessions
  main.createdByAgentId = "owner"
  main.createdByAgentMachineId = "local"
  delete main.harnessId
  navigation.checkouts = []
  delete navigation.workspaces[0].defaultCheckoutId
  delete navigation.workspaces[0].rootDirectory
  const original = structuredClone(navigation)
  const { view, change, replies, calls } = fixture(navigation)
  assert.equal(view.workspaces[0].rename, true)

  replies.listing = { ...navigation, sessions: [], panes: [] }
  replies.saved.name = "🦀  notes"
  assert.deepEqual(await change(request({ name: "  🦀  notes  " })), success("🦀  notes"))
  assert.deepEqual(calls, [read, ["patch", "workspace", "🦀  notes"], refresh])
  assert.deepEqual(navigation, original)
})

test("a fallback chat is never reported as the main session", async () => {
  const { navigation } = chat()
  delete navigation.workspaces[0].mainSessionId
  const { view, change } = fixture(navigation)
  assert.equal(view.workspaces[0].home.id, sessionId)
  assert.deepEqual(await change(request()), success("Garden", ""))
})

test("second and externally observed renames use the exact fresh name", async () => {
  const { change, navigation, replies, calls } = fixture()
  assert.deepEqual(await change(request()), success())

  const workspace = { ...replies.saved }
  replies.listing = { ...navigation, workspaces: [workspace] }
  replies.saved.name = "Orchard"
  const second = request({ before: "Garden", name: "Orchard" })
  assert.deepEqual(await change(second), success("Orchard"))
  assert.deepEqual(calls, [...attempt, read, ["patch", "workspace", "Orchard"], refresh])

  workspace.name = "Outside"
  replies.saved.name = "New"
  calls.length = 0
  for (const before of ["Workspace", "Orchard", "outside"]) {
    assert.deepEqual(await change(request({ before, name: "New" })), rejected)
  }
  assert.deepEqual(calls, [read, read, read])
  assert.deepEqual(await change(request({ before: "Outside", name: "New" })), success("New"))
  assert.deepEqual(calls.slice(3), [read, ["patch", "workspace", "New"], refresh])
})

test("frame previews can advertise rename but cannot read or change a workspace", async () => {
  const { view, change, calls } = fixture(undefined, { patch: undefined })
  assert.equal(view.workspaces[0].rename, true)
  assert.deepEqual(await change(request()), rejected)
  assert.deepEqual(calls, [])
})

test("register admits a launch once and cannot rebind its ID", async () => {
  const { change, register, info, navigation, replies, calls } = fixture()
  const launched = { ...navigation.workspaces[0], id: "launched", mainSessionId: "new-main" }
  navigation.workspaces.push(launched)
  const raw = request({ id: "launched" })
  assert.deepEqual(await change(raw), rejected)
  assert.deepEqual(calls, [])

  const row = grouped(info, navigation).workspaces.find((item) => item.id === "launched")
  for (const mismatch of [{ name: "Stale" }, { project: "Other" }, { id: "LAUNCHED" }]) {
    const stale = { ...row, ...mismatch }
    register(stale, navigation)
    assert.equal(stale.rename, undefined)
  }
  register(row, navigation)
  assert.equal(row.rename, true)
  replies.saved = { ...launched, name: "Garden", hasCustomName: true }
  assert.deepEqual(await change(raw), success("Garden", "new-main", "launched"))

  launched.createdAt = later
  for (const id of ["launched", "LAUNCHED"]) {
    launched.id = id
    const replacement = grouped(info, navigation).workspaces.find((item) => item.id === id)
    register(replacement, navigation)
    assert.equal(replacement.rename, undefined)
    assert.deepEqual(await change(request({ id })), rejected)
  }
  assert.deepEqual(calls, [read, ["patch", "launched", "Garden"], ["refresh", "launched"], read])
})

test("malformed, oversized, unchanged and unlisted requests never reach navigation", async () => {
  const { change, calls } = fixture()
  const invalid = [
    null,
    {},
    "@pin:{}",
    "@rename:",
    "@rename:null",
    "@rename:[]",
    "@rename:{",
    '@rename:{"id":"other","id":"workspace","before":"Workspace","name":"Garden"}',
    request({ id: "../workspace" }),
    request({ id: "WORKSPACE" }),
    request({ id: "unlisted" }),
    request({ before: undefined }),
    request({ before: 1 }),
    request({ before: "" }),
    request({ before: " Workspace " }),
    request({ before: "Work\nspace" }),
    request({ before: "x".repeat(257) }),
    request({ hasCustomName: true })
  ]
  for (const name of [
    undefined,
    0,
    {},
    "",
    "  ",
    " Workspace ",
    "line\nbreak",
    "\ttitle",
    "title\u007f",
    "a\u0085b",
    "\ud800",
    "a".repeat(255) + "🦀",
    "x".repeat(4096)
  ]) {
    invalid.push(request({ name }))
  }
  for (const raw of invalid) assert.deepEqual(await change(raw), rejected)
  assert.deepEqual(calls, [])
})

test("both names can use all 256 UTF-16 units, including escaped characters", async () => {
  const { navigation } = chat()
  const before = '"'.repeat(256)
  const name = "🦀".repeat(128)
  navigation.workspaces[0].name = before
  const { change, replies, calls } = fixture(navigation)
  replies.saved.name = name
  assert.deepEqual(await change(request({ before, name })), success(name))
  assert.deepEqual(calls, [read, ["patch", "workspace", name], refresh])
})

test("lossy or fallback sidebar names never authorize writing over the original text", async () => {
  for (const [name, before] of [
    ["", "Workspace"],
    [" Workspace ", "Workspace"],
    ["One\ntwo", "One two"],
    ["a".repeat(257), "a".repeat(256)],
    ["broken\ud800", "broken�"]
  ]) {
    const { navigation } = chat()
    navigation.workspaces[0].name = name
    const initial = fixture(navigation)
    assert.equal(initial.view.workspaces[0].rename, undefined)
    assert.deepEqual(await initial.change(request({ before })), rejected)
    assert.deepEqual(initial.calls, [])

    const fresh = fixture()
    fresh.replies.listing = navigation
    assert.deepEqual(await fresh.change(request({ before })), rejected)
    assert.deepEqual(fresh.calls, [read])
  }
})

test("registration and preflight require a unique local workspace, project and main", async () => {
  const invalid = {
    remote: ({ workspace }) => (workspace.serverId = "LOCAL"),
    archived: ({ workspace }) => (workspace.isArchived = true),
    archiveStamp: ({ workspace }) => (workspace.archivedAt = later),
    missingCreation: ({ workspace }) => (workspace.createdAt = ""),
    unknownNameState: ({ workspace }) => (workspace.hasCustomName = "false"),
    malformedMain: ({ workspace }) => (workspace.mainSessionId = "../main"),
    bot: ({ project }) => (project.isBot = true),
    archivedProject: ({ project }) => (project.isArchived = true),
    missingProjectCreation: ({ project }) => (project.createdAt = undefined),
    wrongLocation: ({ location }) => (location.projectId = "other"),
    locationAlias: ({ project, location }) =>
      project.locations.push({ ...location, serverId: "LOCAL" }),
    projectAlias: ({ listing, project }) => listing.projects.push({ ...project, id: "PROJECT" }),
    workspaceAlias: ({ listing, workspace }) =>
      listing.workspaces.push({ ...workspace, id: "WORKSPACE" }),
    mainAlias: ({ listing, main }) =>
      listing.sessions.push({ ...main, id: sessionId.toUpperCase() }),
    archivedMain: ({ main }) => (main.archivedAt = later),
    otherOwner: ({ main }) => (main.workspaceId = "other"),
    competingMain: ({ listing }) =>
      listing.workspaces.push({ id: "other", mainSessionId: sessionId.toUpperCase() }),
    delta: ({ listing }) => (listing.deleted = [])
  }
  for (const [label, invalidate] of Object.entries(invalid)) {
    const { navigation: listing } = chat()
    const [project] = listing.projects
    const [workspace] = listing.workspaces
    const [main] = listing.sessions
    invalidate({ listing, project, workspace, main, location: project.locations[0] })

    const launch = fixture({ ...listing, workspaces: [] })
    const row = grouped(launch.info, chat().navigation).workspaces[0]
    launch.register(row, listing)
    assert.equal(row.rename, undefined, label)
    assert.deepEqual(await launch.change(request()), rejected, label)
    assert.deepEqual(launch.calls, [], label)

    const fresh = fixture()
    fresh.replies.listing = listing
    assert.deepEqual(await fresh.change(request()), rejected, label)
    assert.deepEqual(fresh.calls, [read], label)
  }
})

test("a replacement cannot claim success even with the requested custom name", async () => {
  for (const replace of [
    ({ info }) => (info.machineId = "other"),
    ({ navigation }) => (navigation.projects[0].createdAt = later),
    ({ navigation }) => (navigation.workspaces[0].createdAt = later),
    ({ navigation }) => (navigation.workspaces[0].mainSessionId = "other"),
    ({ navigation }) => (navigation.eventCursor = 1),
    ({ navigation }) => {
      navigation.projects[0].id = "new"
      navigation.projects[0].locations[0].projectId = "new"
      navigation.workspaces[0].projectId = "new"
      navigation.sessions[0].projectId = "new"
    }
  ]) {
    const state = fixture()
    Object.assign(state.navigation.workspaces[0], { name: "Garden", hasCustomName: true })
    replace(state)
    assert.deepEqual(await state.change(request()), rejected)
    assert.deepEqual(state.calls, [read])
  }
})

test("an explicit retry can confirm a lost write only for the same custom name", async () => {
  const { change, navigation, replies, calls } = fixture()
  replies.saved = new Error("unconfirmed")
  assert.deepEqual(await change(request()), rejected)
  assert.deepEqual(calls, attempt)

  const [workspace] = navigation.workspaces
  workspace.name = "Garden"
  assert.deepEqual(await change(request()), rejected)
  workspace.hasCustomName = true
  assert.deepEqual(await change(request()), success())
  assert.deepEqual(calls, [...attempt, read, read, refresh])
})

test("a failed read cannot trigger a write or a sidebar refresh", async () => {
  const { change, replies, calls } = fixture()
  replies.listing = new Error("unavailable")
  assert.deepEqual(await change(request()), rejected)
  assert.deepEqual(calls, [read])
})

test("unconfirmed patch replies fail and still invalidate the sidebar", async () => {
  for (const mismatch of [
    { id: "WORKSPACE" },
    { projectId: "PROJECT" },
    { serverId: "LOCAL" },
    { createdAt: later },
    { mainSessionId: undefined },
    { mainSessionId: sessionId.toUpperCase() },
    { name: "Garden " },
    { hasCustomName: false },
    { isArchived: true },
    { archivedAt: later }
  ]) {
    const { change, replies, calls } = fixture()
    Object.assign(replies.saved, mismatch)
    assert.deepEqual(await change(request()), rejected, Object.keys(mismatch).join())
    assert.deepEqual(calls, attempt)
  }
  const { change, replies, calls } = fixture()
  replies.saved = { workspace: replies.saved }
  assert.deepEqual(await change(request()), rejected)
  assert.deepEqual(calls, attempt)
})

test("one change owns the controller across both verification and writing", async () => {
  const { navigation } = chat()
  const [workspace] = navigation.workspaces
  const other = { ...workspace, id: "other", mainSessionId: "other-main" }
  navigation.workspaces.push(other)
  const listing = Promise.withResolvers()
  const writing = Promise.withResolvers()
  const result = Promise.withResolvers()
  const writes = []
  const { change, replies, calls, view } = fixture(navigation, {
    patch(id, name) {
      writes.push([id, name])
      writing.resolve()
      return result.promise
    }
  })
  assert.equal(view.workspaces.find((item) => item.id === "other").rename, true)
  replies.listing = listing.promise
  const second = request({ id: "other" })
  const first = change(request())
  const duringRead = change(second)
  listing.resolve(navigation)
  await Promise.race([writing.promise, first])
  const duringWrite = change(second)
  result.resolve(replies.saved)

  const results = await Promise.all([first, duringRead, duringWrite])
  assert.deepEqual(results, [success(), rejected, rejected])
  assert.deepEqual(calls, [read, refresh])
  assert.deepEqual(writes, [["workspace", "Garden"]])
})
