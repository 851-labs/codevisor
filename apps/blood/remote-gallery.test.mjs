import assert from "node:assert/strict"
import test from "node:test"

import { activeOffice, mac } from "./machine-reader-fixture.mjs"
import { exampleLinks } from "./remote-gallery-fixture.mjs"
import { remoteRoute } from "./remote-routes.mjs"
import { studio } from "./sandbox-fixture.mjs"
import { workspaceLinkRoute } from "./workspace-links.mjs"

async function connected(t, location) {
  const f = await activeOffice(t, location)
  const example = exampleLinks(f.data)
  const home = f.room.snapshot().workspaces[0].home
  const request = "links:" + home.folder
  const list = () => f.relay(request)
  const writes = structuredClone(f.data.log)
  t.after(() => {
    assert.deepEqual(f.local, [])
    assert.deepEqual(f.pair.errors, [])
    assert.deepEqual(f.data.log, writes)
  })
  return { ...f, ...example, example, request, list }
}

const address = (entry) => "@link-target:" + entry.link_token

for (const location of ["projectDirectory", "newWorktree"]) {
  test(
    "a connected " + location + " lists links by workspace and resolves only an explicit selection",
    mac,
    async (t) => {
      const f = await connected(t, location)
      const page = await f.list()
      assert.equal(page.ok, true, JSON.stringify(page))
      const [first] = page.entries
      assert.equal(first.detail, "https://garden.example.org")
      assert.equal(first.title, f.guide.title)
      assert.doesNotMatch(JSON.stringify(page), /view=studio|#pages|sessionId|itemId/)
      assert.deepEqual(f.reads, [f.path])
      const second = await f.relay("@links-more:" + page.links_next)
      assert.equal(second.entries[0].title, "Elevation sketches")
      assert.equal(second.links_next, undefined)
      assert.deepEqual(f.reads, [f.path, f.second])
      assert.equal((await f.relay(address(first))).link_address, f.guide.url)
      assert.equal((await f.relay(address(second.entries[0]))).link_address, f.next.links[0].url)
      assert.equal((await f.relay("@links-more:" + page.links_next)).ok, false)
      assert.deepEqual(f.reads, [f.path, f.second, f.path, f.second])
    }
  )
}

test("a remote sheet can never resolve another view's action after refresh", mac, async (t) => {
  const f = await connected(t)
  const before = await f.list()
  const after = await f.list()
  assert.equal((await f.relay(address(before.entries[0]))).ok, false)
  assert.equal((await f.relay("@links-more:" + before.links_next)).ok, false)
  assert.equal((await f.relay(address(after.entries[0]))).link_address, f.guide.url)
})

test(
  "connected workspaces exclude foreign, private, and ambiguous link sources",
  mac,
  async (t) => {
    const f = await connected(t)
    const other = { ...f.data.session, id: "other", workspaceId: "other-workspace" }
    f.nav.sessions.push(other)
    f.first.links.push(
      { ...f.guide, url: "https://other.example.org", sessionId: other.id },
      { ...f.guide, url: "https://hidden.example.org", hidden: true },
      { ...f.guide, url: "https://stale.example.org", stale: true }
    )
    const page = await f.list()
    assert.equal(page.entries.length, 1)
    assert.ok(page.truncated)
    f.first.links.push({ ...f.guide })
    assert.equal((await f.relay(address(page.entries[0]))).ok, false)
  }
)

for (const [name, change] of [
  [
    "link target",
    (f) => {
      f.guide.url = "https://garden.example.org/replaced"
    }
  ],
  [
    "workspace creation",
    (f) => {
      f.nav.workspaces[0].createdAt = "2025-01-01T00:00:00Z"
    }
  ],
  [
    "chat archive",
    (f) => {
      f.data.session.isArchived = true
    }
  ],
  [
    "checkout identity",
    (f) => {
      f.nav.checkouts[0].path += "/relocated"
    }
  ],
  [
    "event order",
    (f) => {
      f.nav.eventCursor = 0
    }
  ]
]) {
  test(
    "a changed remote " + name + " invalidates an offered link before opening",
    mac,
    async (t) => {
      const f = await connected(t)
      const page = await f.list()
      change(f)
      const response = await f.relay(address(page.entries[0]))
      assert.equal(response.ok, false, JSON.stringify(response))
      assert.equal(response.link_address, undefined)
    }
  )
}

test("a workspace archived during a page read cannot publish the late reply", mac, async (t) => {
  const f = await connected(t)
  f.example.after = () => {
    f.nav.workspaces[0].isArchived = true
  }
  const page = await f.list()
  assert.equal(page.ok, false)
  assert.equal(page.entries, undefined)
})

test("a sandbox lists only links for chats in the assigned workspace", mac, async (t) => {
  const f = await studio(t)
  const { relay, launch } = await f.open()
  const reply = await launch()
  const sample = exampleLinks(f.data)
  sample.first.links.push({
    ...sample.guide,
    sessionId: "outside",
    url: "https://outside.example.org"
  })
  const list = await relay("links:" + reply.workspace.home.folder)
  assert.equal(list.entries.length, 1)
  assert.equal((await relay(address(list.entries[0]))).link_address, sample.guide.url)
})

test("the connected link reader accepts only root requests and the server cursor format", () => {
  const key = "67362435-d512-447d-8425-f24e37ad1d5e"
  assert.ok(workspaceLinkRoute("links:@folder:" + key))
  for (const root of ["@folder:bad", "@source:" + key, "@folder:" + key + ":more", "tree:1/more"]) {
    assert.equal(workspaceLinkRoute("links:" + root), false)
  }
  const path = "workspaces/project/links?limit=60"
  assert.ok(remoteRoute(path, "GET"))
  assert.ok(remoteRoute(path + "&before=Y3Vyc29y", "GET", "sandbox"))
  for (const suffix of ["&before=", "&before=A=", "&after=a", "&extra=query"]) {
    assert.equal(remoteRoute(path + suffix, "GET"), false)
  }
  assert.equal(remoteRoute(path, "POST"), false)
})
