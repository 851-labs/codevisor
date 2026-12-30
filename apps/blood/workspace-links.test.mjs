import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { test } from "node:test"

import { createdAt, later, sessionId } from "./delivery-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { openRoute } from "./reader-routes.mjs"
import { mutations, pipe } from "./settings-transport-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const local = { skip: process.platform === "win32" }
const listing = "GET /v1/workspaces/workspace/links?limit=60"
const nextBefore = Buffer.from(JSON.stringify([createdAt, "reply"])).toString("base64url")
const more = listing + "&before=" + nextBefore
const guide = {
  url: "https://guide.example.org/path/sub?token=confidential#intro",
  title: "Trail guide",
  sessionId,
  itemId: "reply",
  createdAt: later
}

async function inspect(t, mode = "interactive", links = [guide]) {
  const first = { links: structuredClone(links), nextBefore }
  const last = { links: [{ ...guide, url: "https://guide.example.org/return", title: "Return" }] }
  const routes = {
    [listing]: () => ({ status: 200, body: first }),
    [more]: () => ({ status: 200, body: last })
  }
  const server = await managedServer(t, { routes })
  const client = await managedClient(server.home, mode)
  t.after(() => client.close())
  const open = await pipe(t, client.open)
  const { home } = client.snapshot.workspaces[0]
  const route = "links:" + home.folder
  assert.match(route, /^links:tree:\d+$/)
  const nav = server.pages.get("/v1/navigation")
  const page = await open(route)
  assert.equal(page.ok, true)
  t.after(() => assert.deepEqual(mutations(server), []))
  return { ...server, open, route, nav, page, routes, first, last }
}

function target(entry) {
  return "@link-target:" + entry.link_token
}

test("workspace links disclose exact URLs only after a verified action", local, async (t) => {
  for (const mode of ["read-only", "interactive"]) {
    const { page, requests, open } = await inspect(t, mode)
    const [entry] = page.entries
    assert.equal(entry.kind, "link")
    assert.equal(entry.title, guide.title)
    assert.equal(entry.detail, "https://guide.example.org")
    assert.equal(entry.id, "workspace-link:" + entry.link_token)
    assert.doesNotMatch(JSON.stringify(page), /path|token=|confidential|intro|reply|cc636b89/)
    const route = target(entry)
    assert.equal(openRoute(route), true)
    assert.deepEqual(await open(route), { route, ok: true, link_address: guide.url })
    assert.equal(requests.filter((r) => r === listing).length, 2)
    assert.ok(requests.every((r) => !r.includes("guide.example.org")))
  }
})

test(
  "pagination preserves earlier actions, deduplicates addresses and rejects old cursors",
  local,
  async (t) => {
    const { page, open, last, requests, route } = await inspect(t)
    const first = target(page.entries[0])
    const next = "@links-more:" + page.links_next
    assert.ok(openRoute(next))
    assert.ok(!JSON.stringify(page).includes(nextBefore))
    last.links.unshift({ ...guide, itemId: "another" })
    last.nextBefore = nextBefore
    const tail = await open(next)
    assert.equal(tail.entries.length, 1)
    assert.equal(tail.entries[0].title, "Return")
    assert.equal(tail.truncated, true)
    assert.equal(tail.links_next, undefined)
    const second = target(tail.entries[0])
    assert.deepEqual(await open(next), { route: next, ok: false })
    assert.equal((await open(first)).link_address, guide.url)
    assert.equal((await open(second)).link_address, last.links[1].url)
    assert.equal(requests.filter((r) => r === more).length, 2)
    assert.equal((await open(route)).ok, true)
    for (const id of [first, second, next, "@link-target:" + randomUUID()]) {
      const count = requests.length
      assert.deepEqual(await open(id), { route: id, ok: false })
      assert.equal(requests.length, count)
    }
  }
)

test(
  "a failed second page can be retried without exposing the pagination cursor",
  local,
  async (t) => {
    const { page, open, routes } = await inspect(t)
    const route = "@links-more:" + page.links_next
    const handler = routes[more]
    routes[more] = () => ({ status: 503, body: {} })
    assert.deepEqual(await open(route), { route, ok: false })
    routes[more] = handler
    assert.equal((await open(route)).entries[0].title, "Return")
  }
)

test("oversized last messages are paged without discarding links", local, async (t) => {
  const links = Array.from({ length: 245 }, (_, i) => ({
    ...guide,
    url: "https://links.example.org/" + i
  }))
  const { page, open } = await inspect(t, "read-only", links)
  assert.equal(page.entries.length, 240)
  const tail = await open("@links-more:" + page.links_next)
  assert.equal(tail.entries.length, 5)
  assert.equal((await open(target(tail.entries[4]))).link_address, links[244].url)
  assert.equal((await open("@links-more:" + tail.links_next)).entries[0].title, "Return")
})

test(
  "workspace links omit foreign, malformed, private and credential-bearing destinations",
  local,
  async (t) => {
    const hidden = [
      { sessionId: randomUUID() },
      { itemId: "" },
      { createdAt: 3 },
      { isHidden: true },
      { _meta: { private: true } },
      { metadata: { redacted: true } },
      { title: "<codevisor-quote>" },
      ...[
        "https://a:b@example.org/q",
        "https://@example.org/q",
        "file:///tmp",
        "javascript:alert(1)",
        "https:example.org",
        "https://",
        "https://example.org\\bad",
        "http://example.org/\nx",
        "https://example.org/\u202Ex",
        "https://example.org/" + "a".repeat(8192)
      ].map((url) => ({ url }))
    ]
    const safe = { ...guide, title: guide.url, url: "https://valid.test/only-on-open" }
    const { page } = await inspect(t, "interactive", [
      ...hidden.map((change) => ({ ...guide, ...change })),
      safe
    ])
    assert.equal(page.entries.length, 1)
    assert.equal(page.entries[0].title, "valid.test")
    assert.equal(page.truncated, true)
    assert.doesNotMatch(JSON.stringify(page), /confidential|example.org|only-on-open/)
  }
)

test("actions reject stale destinations with the same visible site and label", local, async (t) => {
  const { page, open, first } = await inspect(t)
  const route = target(page.entries[0])
  for (const change of [
    { url: guide.url + "changed" },
    { title: "Other" },
    { itemId: "second" },
    { createdAt },
    { hidden: true },
    { metadata: { private: true } }
  ]) {
    first.links = [{ ...guide, ...change }]
    assert.deepEqual(await open(route), { route, ok: false })
  }
  first.links = [guide, guide]
  assert.deepEqual(await open(route), { route, ok: false })
  first.links = []
  assert.deepEqual(await open(route), { route, ok: false })
})

test(
  "workspace links recheck navigation ownership both before and after reading",
  local,
  async (t) => {
    const { page, open, routes, nav, first } = await inspect(t)
    const route = target(page.entries[0])
    const snapshot = structuredClone(nav)
    const drift = [
      (n) => {
        n.eventCursor--
      },
      (n) => {
        n.sessions[0].createdAt = later
      },
      (n) => {
        n.sessions[0].projectId = "elsewhere"
      },
      (n) => {
        n.sessions[0].metadata = { private: true }
      },
      (n) => {
        n.sessions[0].machineId = "remote"
      },
      (n) => {
        n.sessions.push({ ...n.sessions[0] })
      },
      (n) => {
        n.workspaces[0].isArchived = true
      },
      (n) => {
        n.workspaces[0].createdAt = later
      },
      (n) => {
        n.checkouts[0].createdAt = later
      },
      (n) => {
        n.checkouts[0].path += "/elsewhere"
      }
    ]
    for (const mutate of drift) {
      routes[listing] = () => ({ status: 200, body: first })
      mutate(nav)
      assert.deepEqual(await open(route), { route, ok: false }, mutate.toString())
      Object.assign(nav, structuredClone(snapshot))
      routes[listing] = () => {
        mutate(nav)
        return { status: 200, body: first }
      }
      assert.deepEqual(await open(route), { route, ok: false }, mutate.toString())
      Object.assign(nav, structuredClone(snapshot))
    }
  }
)

test("only opaque workspace link actions are reader routes", () => {
  for (const value of [
    "",
    "../",
    "https://example.org",
    randomUUID() + "\n",
    randomUUID() + ":nested"
  ]) {
    assert.equal(openRoute("@link-target:" + value), false)
    assert.equal(openRoute("@links-more:" + value), false)
  }
})
