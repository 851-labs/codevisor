import assert from "node:assert/strict"
import { test } from "node:test"

import { chat, createdAt, later } from "./delivery-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { openRoute } from "./reader-routes.mjs"
import { savedBrowserPages, savedBrowserRoute } from "./saved-browser.mjs"
import { projectNavigation } from "./workspaces.mjs"
import { managedClient } from "./worktree.mjs"

const url = "https://example.test/guide/panes?theme=light#keys"
function pane(address = url) {
  return {
    id: "guide",
    workspaceId: "workspace",
    providerId: "codevisor",
    paneType: "browser",
    createdAt,
    metadata: JSON.stringify({ url: address })
  }
}
function fixture(address = url, enabled = true) {
  const { navigation } = chat()
  const info = { id: "local" }
  navigation.panes.push(pane(address))
  const { routes, ...view } = projectNavigation(info, navigation)
  view.browser_access = enabled
  const fresh = structuredClone(navigation)
  const calls = []
  const open = savedBrowserPages({ info, navigation, view }, async (path) => {
    calls.push(path)
    return fresh
  })
  const tab = view.workspaces[0].tabs.find((item) => item.id === "browser:guide")
  const route = "@saved-page:" + tab.saved_page
  return { routes, view, navigation, tab, fresh, calls, open, route }
}

test("a saved browser can request its full page without putting the path into navigation", async () => {
  const { open, view, route, tab, calls } = fixture()
  assert.equal(tab.detail, "https://example.test")
  assert.equal(JSON.stringify(view).includes("/guide/panes"), false)
  assert.equal(savedBrowserRoute(route), true)
  assert.equal(openRoute(route), true)
  assert.deepEqual(calls, [])
  assert.deepEqual(await open(route), { route, ok: true, link_address: url })
  assert.deepEqual(calls, ["navigation"])
})

test("a page handle cannot be replayed on another connection or after losing access", async () => {
  const first = fixture()
  const second = fixture()
  assert.equal(fixture(url, false).tab.saved_page, undefined)
  assert.equal((await second.open(first.route)).ok, false)
  assert.deepEqual(second.calls, [])
  first.view.browser_access = false
  assert.equal((await first.open(first.route)).ok, false)
  assert.deepEqual(first.calls, [])
})

test("accepts canonical web addresses including local ports and Unicode", async () => {
  for (const address of [
    "http://127.0.0.1:4100/guide",
    "https://example.test:443/bücher?q=a+b",
    "https://example.test/%E6%9C%AC#toc"
  ]) {
    const { open, route } = fixture(address)
    assert.equal((await open(route)).link_address, new URL(address).href)
  }
})

test("never offers credentials, callback tokens, file locations or malformed addresses", () => {
  for (const input of [
    "https://example.test/",
    "about:blank",
    "file:///tmp/document",
    "https://user:pw@example.test/",
    "https://example.test:0/pages",
    url + "%00",
    url + "%",
    "https://example.test/a\\b",
    url + "\n",
    "https://example.test/?code=example",
    "https://example.test/#access_token=example",
    "https://example.test/redirect?%73ig=example",
    "https://example.test/?q=%2523secret",
    "https://example.test/?api%2Dkey=value",
    "https://attachments.codevisor.invalid/guide",
    "https://example.test/" + "x".repeat(8192)
  ]) {
    assert.equal(fixture(input).tab?.saved_page, undefined)
  }
  for (const invalid of [
    "@saved-page:guide",
    "@saved-page:",
    "@saved-page:https://example.test/",
    fixture().route + ":extra"
  ])
    assert.equal(openRoute(invalid), false)
})

for (const [name, change] of Object.entries({
  "pane replacement": (n) => {
    n.panes.at(-1).createdAt = later
  },
  "new path at the same site": (n) => {
    n.panes.at(-1).metadata = JSON.stringify({ url: "https://example.test/other" })
  },
  "new origin": (n) => {
    n.panes.at(-1).metadata = JSON.stringify({ url: "https://another.test/guide" })
  },
  "pane removal": (n) => {
    n.panes.pop()
  },
  "pane reassignment": (n) => {
    n.panes.at(-1).workspaceId = "other"
  },
  "duplicate ID": (n) => {
    n.panes.push({ ...pane(), id: "Guide" })
  },
  "project replacement": (n) => {
    n.projects[0].createdAt = later
  },
  "workspace archival": (n) => {
    n.workspaces[0].isArchived = true
  },
  "checkout replacement": (n) => {
    n.checkouts[0].path += "/new"
  },
  "machine change": (n) => {
    n.workspaces[0].serverId = "other"
  },
  "incomplete reply": (n) => {
    delete n.sessions
  },
  "incremental listing": (n) => {
    n.deleted = []
  }
})) {
  test("does not disclose the saved address after " + name, async () => {
    const { open, route, fresh } = fixture()
    change(fresh)
    assert.deepEqual(await open(route), { route, ok: false })
  })
}

test(
  "the connected reader checks the saved page again when opened",
  { skip: process.platform !== "darwin" },
  async (t) => {
    const { pages, home, requests } = await managedServer(t)
    const n = pages.get("/v1/navigation")
    n.panes.push(pane())
    const client = await managedClient(home, "interactive")
    t.after(() => client.close())
    const tab = client.snapshot.workspaces[0].tabs.find((item) => item.id === "browser:guide")
    const route = "@saved-page:" + tab.saved_page
    assert.equal((await client.open(route)).link_address, url)
    n.panes.pop()
    assert.deepEqual(await client.open(route), { route, ok: false })
    const reader = await managedClient(home, "read-only")
    t.after(() => reader.close())
    assert.equal(reader.snapshot.browser_access, undefined)
    assert.ok(requests.every((r) => r.startsWith("GET ")))
  }
)
