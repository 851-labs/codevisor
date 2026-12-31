import assert from "node:assert/strict"
import { hash, randomUUID } from "node:crypto"
import test from "node:test"
import { setImmediate } from "node:timers/promises"

import { feedReader } from "./feed-reader.mjs"
import { activeOffice, mac } from "./machine-reader-fixture.mjs"
import { chatPictures } from "./picture-sources.mjs"
import { upstairsFeed } from "./remote-feed-fixture.mjs"
import { remoteFeedRoute } from "./remote-feed-route.mjs"
import { remoteRoute } from "./remote-routes.mjs"

function offline() {
  throw new Error("Unexpected local transfer.")
}

async function office(t, assets) {
  const f = await activeOffice(t, undefined, assets)
  const site = upstairsFeed(f.data, f.id)
  const local = []
  const held = []
  const get = async (path) => {
    if (path === "feature-flags") return f.data.localFeedFlags()
    if (path === "feed?limit=20") return { threads: structuredClone(held) }
    if (path === "feed/people") return { people: [] }
    if (path.startsWith("feed/posts/")) {
      const thread = held.find((row) => row.posts.some((p) => path === "feed/posts/" + p.id))
      if (thread) return structuredClone(thread)
    }
    throw new Error("Unexpected local read.")
  }
  const feed = feedReader({
    get,
    write(...args) {
      local.push(args)
      throw new Error("Unexpected local change.")
    },
    info: f.api.info,
    peers: f.fleet.feeds
  })
  async function run(task, rest = {}) {
    let result = feed.request("@feed:" + JSON.stringify({ task, ...rest }))
    while (result.waiting) {
      await setImmediate()
      result = feed.request("@feed:" + JSON.stringify({ task: "poll", ticket: result.ticket }))
    }
    return result
  }
  t.after(() => assert.deepEqual(local, []))
  return { ...f, site, held, run, feed }
}

test(
  "a connected feed reads on the owning machine and links to its verified agent",
  mac,
  async (t) => {
    const f = await office(t)
    assert.deepEqual(f.fleet.feeds(), [f.room.feed])
    assert.ok(f.room.feed)
    const home = await f.run("home")
    assert.equal(home.ok, true)
    const groups = home.feed.groups
    assert.equal(groups.length, 1, JSON.stringify([f.site.reads, f.pair.errors]))
    const row = groups[0].posts[0]
    assert.equal(row.content, f.site.root.text)
    assert.equal(row.author.session, f.id)
    assert.equal(row.author.relay, f.key)
    assert.equal(home.feed.computers, 2)
    assert.equal(row.machine, "Upstairs")
    assert.equal(row.reply_via, "Upstairs")
    assert.equal(home.feed.people[0].session, f.id)
    assert.ok(f.site.reads.includes("feed/people"))
    assert.deepEqual(f.site.writes, [])
    assert.deepEqual(f.pair.errors, [])
  }
)

test("like, reply and removal stay with the remote thread", mac, async (t) => {
  const f = await office(t)
  const post = f.site.root.id
  await f.run("home")
  const thread = await f.run("thread", { post })
  assert.equal(thread.ok, true)
  const reaction = await f.run("like", { post, liked: true })
  assert.equal(reaction.ok, true)
  assert.equal(reaction.feed.groups[0].posts[0].liked, true)
  const response = await f.run("post", { post, text: "Thanks for the update." })
  assert.equal(response.ok, true)
  const result = response.feed.groups[0].posts.at(-1)
  assert.equal(result.parent, post)
  assert.equal(result.content, "Thanks for the update.")
  const deleted = await f.run("remove", { post: result.key, confirmed: true })
  assert.equal(deleted.ok, true)
  assert.deepEqual(f.site.posts, [f.site.root])
  assert.deepEqual(
    f.site.writes.map((w) => [w.method, w.path]),
    [
      ["PUT", "feed/posts/lake-design/like"],
      ["POST", "feed/posts"],
      ["DELETE", "feed/posts/" + result.key]
    ]
  )
  assert.deepEqual(f.pair.errors, [])
})

test("a remote photo uses its verified holder and expires when the Feed closes", mac, async (t) => {
  const controller = new AbortController()
  const pictures = chatPictures(1, controller.signal, offline, offline, {
    context: {},
    get: offline
  })
  t.after(async () => {
    controller.abort()
    await pictures.close()
  })
  const f = await office(t, { pictures: pictures.remote })
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64"
  )
  const id = randomUUID()
  const item = {
    fileId: id,
    name: "lake.png",
    mimeType: "image/png",
    sizeBytes: png.length,
    sha256: hash("sha256", png)
  }
  f.uploads.push({ value: { id, mimeType: item.mimeType }, body: png })
  f.site.root.media.push(item)
  const home = await f.run("home")
  const token = home.feed.groups[0].posts[0].files[0].preview
  assert.ok(token)
  assert.equal(JSON.stringify(home).includes(id), false)
  assert.deepEqual(await pictures.callbacks.original(token), png)
  assert.equal(f.feed.media.lookup(token), undefined)
  f.site.enabled = false
  await assert.rejects(pictures.callbacks.original(token))
  f.site.enabled = true
  await f.run("leave")
  await assert.rejects(pictures.callbacks.original(token))
  assert.deepEqual(f.site.writes, [])
})

test(
  "a user can respond once to a duplicated post using its author’s connected machine",
  mac,
  async (t) => {
    const f = await office(t)
    const root = f.site.root
    f.held.push({ rootId: root.id, bumpedAt: root.createdAt, posts: [structuredClone(root)] })
    const home = await f.run("home")
    assert.equal(home.feed.groups.length, 1)
    const reply = await f.run("post", {
      post: root.id,
      text: "@lake Please check the ramp.",
      mentions: [home.feed.people[0].key]
    })
    assert.equal(reply.ok, true)
    assert.equal(f.site.writes.length, 1)
    assert.deepEqual(f.site.writes[0].body.mentions, [f.site.agent])
    assert.equal(reply.feed.groups[0].posts[1].mentions[0].relay, f.key)
  }
)

for (const machine of ["local", "enabled"]) {
  const scope = machine === "enabled" ? "remote" : "local"
  test(
    "an inactive " + scope + " Feed flag invalidates a selected post before writing",
    mac,
    async (t) => {
      const f = await office(t)
      const home = await f.run("home")
      const post = home.feed.groups[0].posts[0].key
      f.site[machine] = false
      const action = await f.run("like", { post, liked: true })
      assert.equal(action.ok, false)
      assert.deepEqual(f.site.writes, [])
      const refresh = await f.run("refresh")
      if (machine === "local") assert.equal(refresh.reason, "disabled")
      else assert.equal(refresh.feed.groups.length, 0)
    }
  )
}

test(
  "a mismatched account cannot keep a remote author reachable from the timeline",
  mac,
  async (t) => {
    const f = await office(t)
    const home = await f.run("home")
    const post = home.feed.groups[0].posts[0].key
    f.account.userId = "changed"
    const result = await f.run("post", { post, text: "New sketches" })
    assert.equal(result.ok, false)
    assert.deepEqual(f.site.writes, [])
    const page = await f.run("refresh")
    assert.deepEqual(page.feed.groups, [])
    assert.deepEqual(page.feed.people, [])
  }
)

test("only the dedicated Feed transport permits these reads and writes", () => {
  const cursor = "feed?limit=20&before=2026-01-02T00%3A00%3A00.000Z"
  for (const [method, path] of [
    ["GET", cursor],
    ["GET", "feature-flags"],
    ["GET", "feed/people"],
    ["GET", "feed?limit=20"],
    ["GET", "feed/posts/thread-1"],
    ["PUT", "feed/posts/thread-1/like"],
    ["DELETE", "feed/posts/thread-1"],
    ["POST", "feed/posts"]
  ]) {
    assert.equal(remoteFeedRoute(path, method), true)
    assert.equal(remoteRoute(path, method), false)
  }
  for (const [method, path] of [
    ["GET", "feed"],
    ["POST", "feature-flags"],
    ["PATCH", "feed/posts"],
    ["POST", "feed/posts/thread-1"],
    ["GET", "feed/posts/.."],
    ["GET", "feed?limit=50"],
    ["GET", cursor + "&all=true"],
    ["GET", decodeURIComponent(cursor)],
    ["GET", "feed?limit=20&before=1"],
    ["PUT", "feed/posts/post-1/like/like"],
    ["DELETE", "feed/posts/post-1/like"],
    ["DELETE", "feed/posts/id?all=true"],
    ["POST", "feed/posts/"],
    ["GET", "feed?limit=20&before=%"],
    ["GET", "sessions/session-1"],
    ["GET", null]
  ])
    assert.equal(remoteFeedRoute(path, method), false)
})

test(
  "an explicit retry uses the original id and cannot switch to another holder after an uncertain reply",
  mac,
  async (t) => {
    const f = await office(t)
    const root = f.site.root
    f.held.push({ rootId: root.id, bumpedAt: root.createdAt, posts: [structuredClone(root)] })
    const send = f.data.feed
    let once = true
    f.data.feed = async (...args) => {
      const result = await send(...args)
      if (args[0] === "POST" && once) {
        once = false
        return { status: 201, value: {} }
      }
      return result
    }
    await f.run("home")
    const reply = { post: root.id, text: "Move the ramp two metres." }
    const failed = await f.run("post", reply)
    assert.equal(failed.reason, "unconfirmed")
    assert.equal(f.site.writes.length, 1)
    f.site.enabled = false
    await f.run("refresh")
    assert.equal((await f.run("post", reply)).ok, false)
    assert.equal(f.site.writes.length, 1)
    f.site.enabled = true
    await f.run("refresh")
    assert.equal((await f.run("post", reply)).ok, true)
    assert.equal(f.site.writes.length, 2)
    assert.equal(f.site.writes[0].body.id, f.site.writes[1].body.id)
    assert.equal(f.site.posts.length, 2)
  }
)

for (const copy of [true, false]) {
  test(
    "a revoked machine leaves an open thread " +
      (copy ? "on its remaining holder" : "without stale content"),
    mac,
    async (t) => {
      const f = await office(t)
      const root = f.site.root
      if (copy)
        f.held.push({ rootId: root.id, bumpedAt: root.createdAt, posts: [structuredClone(root)] })
      await f.run("home")
      const thread = await f.run("thread", { post: root.id })
      assert.equal(thread.feed.thread, root.id)
      f.site.enabled = false
      const current = await f.run("refresh")
      assert.equal(current.ok, true)
      assert.equal(current.feed.thread, copy ? root.id : "")
      assert.equal(current.feed.groups.length, copy ? 1 : 0)
      assert.deepEqual(current.feed.people, [])
      if (copy) assert.equal(current.feed.groups[0].posts[0].author.session, "")
      f.site.enabled = true
      const restored = await f.run("home")
      assert.equal(restored.feed.groups.length, 1)
      assert.equal(restored.feed.groups[0].posts[0].author.session, f.id)
    }
  )
}
