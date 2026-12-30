import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { chat, createdAt, later } from "./delivery-fixture.mjs"
import { watchSidebar } from "./sidebar.mjs"
import { projectNavigation, verifyTab } from "./workspaces.mjs"

function browser(id) {
  return {
    id,
    workspaceId: "workspace",
    providerId: "codevisor",
    paneType: "browser",
    createdAt,
    metadata: JSON.stringify({ url: "https://example.test/start?private=true" })
  }
}

function watch({ access = true, saved = true } = {}) {
  const { navigation } = chat()
  const info = { id: "local" }
  if (saved) navigation.panes.push(browser("guide"), browser("notes"))
  const { routes, ...view } = projectNavigation(info, navigation)
  const listing = structuredClone(navigation)
  const get = async (path) => {
    if (path === "events/cursor") return { cursor: listing.eventCursor }
    assert.equal(path, "navigation")
    return listing
  }
  const { poll, register } = watchSidebar({ info, navigation, routes, view, verifyTab, get })
  view.browser_access = access
  async function next() {
    listing.eventCursor++
    assert.equal(poll().waiting, true)
    await setImmediate()
    const result = poll()
    assert.equal(result.ok, true)
    assert.equal(result.through, listing.eventCursor)
    assert.doesNotMatch(JSON.stringify(result), /example\.test|private|\/project|native-thread/u)
    return result.sidebar
  }
  return { listing, next, register }
}

const blocked = [{ id: "workspace", tabs: [], browser_disabled: true }]
const guide = [{ id: "workspace", tabs: [], removed_browsers: ["browser:guide"] }]

for (const [name, change] of Object.entries({
  "archived workspace": (pages) => {
    pages.workspaces[0].isArchived = true
  },
  "workspace deletion": (pages) => {
    pages.workspaces.length = 0
  },
  "recreated workspace": (pages) => {
    pages.workspaces[0].createdAt = later
  },
  "replaced project": (pages) => {
    pages.projects[0].createdAt = later
  },
  "moved checkout": (pages) => {
    pages.checkouts[0].path = "/elsewhere"
  },
  "retired checkout": (pages) => {
    pages.checkouts[0].retiredAt = later
  },
  "moved workspace": (pages) => {
    pages.workspaces[0].serverId = "elsewhere"
  }
})) {
  test(`sidebar retires even client-created private browsers on ${name}`, async () => {
    const { listing, next } = watch({ saved: false })
    change(listing)
    assert.deepEqual(await next(), blocked)
  })
}

for (const [name, changes] of Object.entries({
  replaced: { createdAt: later },
  reassigned: { workspaceId: "another" },
  retyped: { paneType: "terminal" },
  redirected: { metadata: JSON.stringify({ url: "https://different.test" }) },
  foreign: { resourceServerId: "remote" },
  unsupported: { providerId: "other" },
  unresolved: { checkoutId: "other" }
})) {
  test(`sidebar retires only the ${name} saved browser`, async () => {
    const { listing, next } = watch()
    Object.assign(listing.panes[1], changes)
    assert.deepEqual(await next(), guide)
  })
}

test("sidebar requires a complete listing to close a removed browser", async () => {
  const { listing, next } = watch()
  listing.panes.splice(1, 1)
  const checkouts = listing.checkouts
  delete listing.checkouts
  assert.deepEqual(await next(), [])
  listing.checkouts = checkouts
  listing.deleted = {}
  assert.deepEqual(await next(), [])
  delete listing.deleted
  assert.deepEqual(await next(), guide)
})

test("sidebar keeps the private session when the same site changes path or title", async () => {
  const { listing, next } = watch()
  Object.assign(listing.panes[1], {
    title: "Changelog",
    metadata: JSON.stringify({ url: "https://example.test/version-two" })
  })
  assert.deepEqual(await next(), [])
})

test("sidebar does not lose registered browser identities on a chat-only refresh", async () => {
  const { listing, next, register } = watch()
  const row = projectNavigation({ id: "local" }, listing).workspaces[0]
  register({ ...row, tabs: [] }, listing)
  listing.panes.splice(1, 1)
  assert.deepEqual(await next(), guide)
})

test("new workspace ordering cannot make the original browser fall out of the validation set", async () => {
  const { listing, next } = watch()
  for (let i = 0; i < 130; i++)
    listing.workspaces.push({ ...listing.workspaces[0], id: "earlier-" + i, sidebarPosition: "a" })
  assert.deepEqual(await next(), [])
  listing.panes.splice(1, 1)
  assert.deepEqual(await next(), guide)
})

test("sidebar leaves browser lifecycle out of read-only data", async () => {
  const { listing, next } = watch({ access: false })
  listing.workspaces[0].isArchived = true
  assert.deepEqual(await next(), [])
})
