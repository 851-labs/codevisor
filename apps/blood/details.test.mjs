import assert from "node:assert/strict"
import { test } from "node:test"

import { projectBots } from "./bot-roster.mjs"
import { chat, createdAt, later, sessionId } from "./delivery-fixture.mjs"
import { projectDetails, workspaceDetails } from "./details.mjs"

const workspace = {
  server: "local",
  project: "project",
  workspace: "workspace",
  workspaceCreated: createdAt
}
const selected = {
  ...workspace,
  checkout: "checkout",
  session: sessionId,
  sessionCreated: createdAt
}

test("the workspace head wins over an older default checkout head", async () => {
  const listing = navigation()
  listing.projects[0].name = "  Paper\n\tGarden  "
  listing.projects[0].repoUrl = "https://example.invalid/private"
  listing.checkouts[0].worktreeName = "peony"
  listing.checkouts[0].git = { branch: "previous" }
  const before = structuredClone(listing)
  const { get, requests } = measurement(16384)

  const details = await workspaceDetails(get, workspace, listing)

  assert.deepEqual(details, {
    project: "Paper Garden",
    branch: "main",
    worktree: "peony",
    size: "16 kB"
  })
  assert.deepEqual(requests, ["workspaces/workspace/size"])
  assert.deepEqual(listing, before)
})

test("a file uses the selected checkout for Git and the workspace for size", async () => {
  const listing = navigation()
  listing.sessions[0].worktreeName = "main-tree"
  const checkout = addSideCheckout(listing)
  listing.checkouts.push(
    { ...checkout, id: "retired", retiredAt: later },
    { ...checkout, id: "remote", serverId: "remote" }
  )
  const owner = { ...workspace, checkout: "side", checkoutCreated: createdAt }
  const { get, requests } = measurement(500)
  assert.deepEqual(await workspaceDetails(get, owner, listing), {
    project: "Garden",
    branch: "feature/card",
    worktree: "iris",
    size: "500 bytes"
  })
  assert.deepEqual(requests, ["workspaces/workspace/size"])

  delete checkout.git
  delete checkout.worktreeName
  assert.deepEqual(projectDetails(owner, listing), { project: "Garden", branch: "", worktree: "" })

  checkout.retiredAt = later
  assert.throws(() => projectDetails(owner, listing), /no longer available/)
})

test("a side chat can supply its own worktree name and detached head", () => {
  const listing = navigation()
  const checkout = addSideCheckout(listing)
  delete checkout.worktreeName
  checkout.git = { branch: null, detachedHead: "aBc9876" }
  listing.workspaces[0].mainSessionId = "another"
  listing.panes[0].checkoutId = checkout.id
  Object.assign(listing.sessions[0], {
    checkoutId: checkout.id,
    cwd: checkout.path,
    worktreeName: "violet"
  })
  const owner = { ...selected, checkout: checkout.id }
  assert.deepEqual(projectDetails(owner, listing), {
    project: "Garden",
    branch: "aBc9876 (detached)",
    worktree: "violet"
  })

  checkout.worktreeName = "iris"
  checkout.git.branch = "topic"
  assert.deepEqual(projectDetails(owner, listing), {
    project: "Garden",
    branch: "topic",
    worktree: "iris"
  })
})

test("an active bot home works with a closed pane and no registered checkout", async () => {
  const { owner, listing } = botHome()
  listing.checkouts = []
  delete listing.workspaces[0].defaultCheckoutId
  delete listing.workspaces[0].git
  delete listing.sessions[0].checkoutId
  const result = await workspaceDetails(async () => ({ bytes: 0 }), owner, listing)
  assert.deepEqual(result, { project: "Garden", branch: "", worktree: "", size: "Zero bytes" })
})

test("a refreshed workspace distinguishes unknown Git from a known empty or invalid head", () => {
  const listing = navigation()
  listing.checkouts[0].git = { branch: "checkout-head" }
  for (const [git, expected] of [
    [undefined, "checkout-head"],
    [{ branch: null }, ""],
    [{ branch: " topic ", detachedHead: "cafe" }, "cafe (detached)"],
    [{ branch: "\n", detachedHead: "abc" }, ""],
    [{ detachedHead: "not-hex" }, ""],
    [{ detachedHead: "a".repeat(65) }, ""]
  ]) {
    listing.workspaces[0].git = git
    assert.equal(projectDetails(workspace, listing).branch, expected)
  }
})

test("only bounded display strings cross the card boundary", () => {
  const listing = navigation()
  for (const value of [
    "/private/checkout",
    "~/local/project",
    "../worktrees/other",
    "C:\\local\\private",
    "https://example.invalid/hidden",
    "dir=/private/checkout",
    "access_token=hidden",
    "Bearer hidden",
    "<codevisor-event data=hidden>",
    { name: "private" }
  ]) {
    listing.projects[0].name = value
    listing.workspaces[0].git = { branch: value }
    listing.checkouts[0].worktreeName = value
    assert.deepEqual(projectDetails(workspace, listing), { project: "", branch: "", worktree: "" })
  }

  listing.projects[0].name = "Garden\u0000\u202e" + sessionId
  listing.workspaces[0].git = { branch: "topic\u202e/private" }
  listing.checkouts[0].worktreeName = "w".repeat(300)
  assert.deepEqual(projectDetails(workspace, listing), {
    project: "Garden …",
    branch: "",
    worktree: "w".repeat(256)
  })
})

test("invalid owners and partial navigation never start a size request", async () => {
  const listing = navigation()
  for (const change of [
    { workspace: "../other" },
    { server: "LOCAL" },
    { project: "other" },
    { disabled: true },
    { workspaceCreated: later },
    { session: undefined },
    { sessionCreated: undefined },
    { sessionCreated: later },
    { session: sessionId.toUpperCase() }
  ]) {
    await rejected({ ...selected, ...change }, listing, Object.keys(change).join())
  }
  for (const change of [{ deleted: [] }, { deleted: [{ table: "projects", id: "project" }] }])
    await rejected(selected, { ...listing, ...change }, "navigation delta")
  for (const table of ["projects", "workspaces", "sessions", "panes", "checkouts"]) {
    await rejected(selected, { ...listing, [table]: null }, table)
    const rows = listing[table]
    const alias = { ...rows[0], id: rows[0].id.toUpperCase() }
    await rejected(selected, { ...listing, [table]: [...rows, alias] }, table + " alias")
  }
})

test("a replaced, inactive or conflicting local identity stops the projection", async () => {
  const cases = {
    projects: [
      { deleted: true },
      { enabled: false },
      { locations: [{ projectId: "other", serverId: "local" }] },
      { locations: [{ projectId: "project", serverId: "remote" }] }
    ],
    workspaces: [
      { serverId: "remote" },
      { projectId: "other" },
      { createdAt: later },
      { isArchived: true },
      { isArchived: undefined },
      { archivedAt: later },
      { rootDirectory: "/private/replacement" }
    ],
    sessions: [
      { serverId: "remote" },
      { workspaceId: "other" },
      { projectId: "other" },
      { createdAt: later },
      { archivedAt: later },
      { isArchived: true },
      { isActive: false },
      { checkoutId: "other" },
      { cwd: "/private/other" }
    ],
    panes: [
      { resourceServerId: "remote" },
      { workspaceId: "other" },
      { resourceId: sessionId.toUpperCase() },
      { checkoutId: "other" }
    ]
  }
  for (const [table, changes] of Object.entries(cases)) {
    for (const change of changes) {
      const listing = navigation()
      Object.assign(listing[table][0], change)
      await rejected(selected, listing, table + " " + Object.keys(change))
    }
  }
})

test("competing local locations, main sessions or chat panes are ambiguous", async () => {
  const listing = navigation()
  const { locations } = listing.projects[0]
  locations.push({ ...locations[0], serverId: "LOCAL" })
  await rejected(selected, listing, "location")
  locations.pop()

  listing.workspaces.push({ id: "other", mainSessionId: sessionId.toUpperCase() })
  await rejected(selected, listing, "main session")
  listing.workspaces.pop()

  listing.panes.push({ ...listing.panes[0], id: "other" })
  await rejected(selected, listing, "chat pane")
})

test("an invalid selected checkout never falls back to the valid default", async () => {
  const owner = { ...workspace, checkout: "side", checkoutCreated: createdAt }
  for (const change of [
    { id: "SIDE" },
    { projectId: "other" },
    { serverId: "other" },
    { createdAt: later },
    { retiredAt: later },
    { deletedAt: later },
    { path: "/private/../other" }
  ]) {
    const listing = navigation()
    Object.assign(addSideCheckout(listing), change)
    await rejected(owner, listing, Object.keys(change).join())
  }

  const listing = navigation()
  for (const checkout of ["missing", null, ""])
    await rejected({ ...workspace, checkout }, listing, "invalid selection")
  listing.checkouts[0].retiredAt = later
  await rejected(workspace, listing, "retired default")
})

test("two live checkout IDs cannot claim the same local directory or worktree", async () => {
  const owner = { ...workspace, checkout: "side" }
  for (const conflict of [
    { path: "/private/worktrees/iris" },
    { worktreeName: "iris" },
    { worktreeId: "iris-id" }
  ]) {
    const listing = navigation()
    addSideCheckout(listing).worktreeId = "iris-id"
    const other = { ...listing.checkouts[0], id: "another", path: "/private/other", ...conflict }
    listing.checkouts.push(other)
    await rejected(owner, listing, Object.keys(conflict).join())
  }
})

test("the bot route must still identify its active home", async () => {
  const { owner, listing } = botHome()
  await rejected({ ...owner, state: "archived" }, listing, "archived bot")
  await rejected({ ...owner, archivedAt: later }, listing, "archived date")
  await rejected({ ...owner, projectCreated: later }, listing, "replaced project")
  listing.projects[0].isBot = false
  await rejected(owner, listing, "ordinary project")
  listing.projects[0].isBot = true
  listing.workspaces[0].mainSessionId = "replacement"
  await rejected(owner, listing, "changed home")
})

test("file sizes use decimal units and adaptive precision", async () => {
  const listing = navigation()
  for (const [bytes, expected] of [
    [1, "1 byte"],
    [999, "999 bytes"],
    [1000, "1 kB"],
    [1_234_567, "1.2 MB"],
    [1_234_567_890, "1.23 GB"],
    [2_000_000_000_000, "2 TB"]
  ]) {
    const details = await workspaceDetails(async () => ({ bytes }), workspace, listing)
    assert.equal(details.size, expected)
  }
})

test("missing, invalid or failed measurements leave the rest of the card intact", async () => {
  const listing = navigation()
  const expected = { project: "Garden", branch: "main", worktree: "", size: "" }
  for (const bytes of [undefined, null, "0", -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    const get = async () => ({ bytes })
    assert.deepEqual(await workspaceDetails(get, selected, listing), expected)
  }
  const failure = new Error("private endpoint error")
  const unavailable = () => Promise.reject(failure)
  assert.deepEqual(await workspaceDetails(unavailable, selected, listing), expected)
})

test("a slow size endpoint cannot hold up the card past two seconds", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const first = Promise.withResolvers()
  const second = Promise.withResolvers()
  const early = workspaceDetails(() => first.promise, workspace, navigation())
  const late = workspaceDetails(() => second.promise, workspace, navigation())
  try {
    t.mock.timers.tick(1_999)
    first.resolve({ bytes: 1000 })
    assert.equal((await early).size, "1 kB")

    t.mock.timers.tick(1)
    assert.deepEqual(await late, { project: "Garden", branch: "main", worktree: "", size: "" })
  } finally {
    first.resolve()
    second.resolve()
    await Promise.allSettled([early, late])
  }
})

function measurement(bytes) {
  const requests = []
  const get = async (path) => {
    requests.push(path)
    return { bytes, path: "/private/checkout" }
  }
  return { get, requests }
}

async function rejected(owner, listing, reason) {
  const { get, requests } = measurement(128)
  await assert.rejects(workspaceDetails(get, owner, listing), /no longer available/, reason)
  assert.deepEqual(requests, [], reason)
}

function navigation() {
  const { navigation: listing } = chat("/private/checkout")
  listing.projects[0].name = "Garden"
  listing.workspaces[0].handle = "private-handle"
  listing.workspaces[0].git = { branch: "main", pullRequest: { title: "private" } }
  return listing
}

function addSideCheckout(listing) {
  const checkout = {
    ...listing.checkouts[0],
    id: "side",
    path: "/private/worktrees/iris",
    worktreeName: "iris",
    git: { branch: "feature/card", detachedHead: "deadbeef" }
  }
  listing.checkouts.push(checkout)
  return checkout
}

function botHome() {
  const listing = navigation()
  listing.projects[0].isBot = true
  listing.panes = []
  const info = { kind: "local", id: "local", machineId: "host" }
  const bot = {
    id: "atlas",
    name: "Atlas",
    serverId: "local",
    projectId: "project",
    workspaceId: "workspace",
    sessionId,
    isArchived: false,
    createdAt
  }
  const owner = projectBots(info, listing, [bot]).routes.get("atlas")
  return { owner, listing }
}
