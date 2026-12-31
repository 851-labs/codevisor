import assert from "node:assert/strict"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { feedServer } from "./feed-fixture.mjs"
import { selection } from "./staging.mjs"
import { managedClient } from "./worktree.mjs"

const route = (input) => "@feed:" + JSON.stringify(input)

async function connect(t, mode = "interactive", options) {
  const server = await feedServer(t, options)
  const client = await managedClient(server.home, mode)
  t.after(() => client.close())
  const open = (input) => client.open(route(input))
  async function finish(reply) {
    const signal = AbortSignal.timeout(30000)
    while (reply.waiting) {
      await setImmediate(undefined, { signal })
      reply = await open({ task: "poll", ticket: reply.ticket })
    }
    assert.equal(reply.route, "@feed")
    return reply
  }
  async function read(task, params = {}) {
    const result = await finish(await open({ task, ...params }))
    assert.equal(result.ok, true, task + " " + result.reason)
    return result.feed ?? result
  }
  return { ...server, open, finish, client, read }
}

test("opening Feed offers roots, two most recent replies, author chats and earlier pages", async (t) => {
  const { client, read, posts, writes } = await connect(t)
  assert.equal(client.snapshot.feed_enabled, true)
  const page = await read("home")
  assert.equal(page.writable, true)
  assert.equal(page.groups.length, 20)
  assert.equal(page.thread, "")
  assert.equal(page.more, true)
  const first = page.groups[0]
  assert.equal(first.total, 4)
  assert.deepEqual(
    first.posts.map((p) => p.key),
    ["feed-1", "reply-2", "reply-3"]
  )
  assert.equal(first.posts[0].author.bot, "fern")
  assert.equal(first.posts[0].content, posts.get("feed-1").text)
  assert.equal(page.groups[1].posts[0].liked, true)
  assert.equal(page.groups[1].posts[0].likes, 2)
  const more = await read("older")
  assert.equal(more.groups.length, 22)
  assert.equal(more.groups.at(-1).root, "feed-22")
  assert.equal(more.more, false)
  const full = await read("thread", { post: "reply-3" })
  assert.equal(full.thread, "feed-1")
  assert.equal(full.groups.length, 1)
  assert.equal(full.groups[0].posts.length, 4)
  assert.equal((await read("home")).groups.length, 22)
  assert.deepEqual(writes, [])
})

test("Feed is off until enabled and performs no disabled reads or writes", async (t) => {
  const { client, open, finish, requests, writes } = await connect(t, "interactive", {
    enabled: false
  })
  assert.equal(client.snapshot.feed_enabled, false)
  assert.equal((await finish(await open({ task: "home" }))).reason, "disabled")
  assert.equal((await finish(await open({ task: "post", text: "No" }))).ok, false)
  assert.equal(
    requests.some((path) => path.includes("/v1/feed")),
    false
  )
  assert.deepEqual(writes, [])
})

test("browsing Feed tracks unread changes and rejects all edits", async (t) => {
  const { read, open, finish, requests, writes, addReply } = await connect(t, "read-only")
  assert.equal((await read("peek")).feed_unread, true)
  const page = await read("home")
  assert.equal(page.writable, false)
  assert.deepEqual(page.people, [])
  await read("seen", { seen: page.latest_ms })
  assert.equal((await read("peek")).feed_unread, false)
  addReply("feed-1", "Two new planters")
  assert.equal((await read("peek")).feed_unread, true)
  for (const action of [
    { task: "post", text: "No" },
    { task: "remove", post: "feed-1", confirmed: true },
    { task: "like", post: "feed-1", liked: true }
  ])
    assert.equal((await finish(await open(action))).ok, false)
  assert.equal(
    (await read("thread", { post: "feed-1" })).groups[0].posts.at(-1).content,
    "Two new planters"
  )
  assert.equal(
    requests.every((path) => path.startsWith("GET ")),
    true
  )
  assert.deepEqual(writes, [])
})

test("Feed publishes as the user and replies to exactly the selected post", async (t) => {
  const { read, writes } = await connect(t)
  const { people } = await read("home")
  const fern = people.find((p) => p.bot === "fern")
  assert.ok(fern)
  const first = await read("post", {
    text: "  @fern Review the courtyard. @other  ",
    mentions: [fern.key]
  })
  assert.ok(first.notice.includes("@other"))
  const sent = first.groups[0].posts[0]
  assert.equal(sent.author.kind, "user")
  assert.equal(sent.content, "@fern Review the courtyard. @other")
  assert.equal(sent.mentions[0].bot, "fern")
  assert.equal(writes.length, 1)
  assert.equal(writes[0].body.agentId, undefined)
  assert.equal(writes[0].body.id, sent.key)
  await read("thread", { post: "reply-2" })
  const reply = await read("post", { text: "🌱".repeat(280), post: "reply-2" })
  assert.equal(reply.groups[0].posts.at(-1).parent, "reply-2")
  assert.equal(writes.at(-1).body.replyToId, "reply-2")
})

test("likes round trip, deletion requires confirmation and removed posts cannot be acted on", async (t) => {
  const { read, writes, open, finish } = await connect(t)
  await read("home")
  const post = "feed-1"
  const saved = await read("like", { post, liked: true })
  assert.equal(saved.groups[0].posts[0].liked, true)
  const back = await read("like", { post, liked: false })
  assert.equal(back.groups[0].posts[0].liked, false)
  assert.equal((await finish(await open({ task: "remove", post }))).ok, false)
  await read("thread", { post })
  const page = await read("remove", { post, confirmed: true })
  assert.equal(page.thread, "")
  assert.ok(!page.groups.some((row) => row.root === post))
  assert.equal((await finish(await open({ task: "remove", post, confirmed: true }))).ok, false)
  assert.deepEqual(
    writes.map((w) => [w.method, w.status]),
    [
      ["PUT", 200],
      ["PUT", 200],
      ["DELETE", 204]
    ]
  )
})

test("Feed rejects unoffered posts, stale metadata, hidden mentions and invalid drafts before writing", async (t) => {
  const { read, writes, open, finish, posts } = await connect(t)
  await read("home")
  posts.get("feed-2").text = "Changed"
  for (const action of [
    { task: "post", text: " " },
    { task: "post", text: "🌱".repeat(281) },
    { task: "post", text: "@fern", mentions: ["forged"] },
    { task: "post", text: "a", attachments: ["forged"] },
    { task: "like", post: "feed-1", liked: "false" },
    { task: "like", post: "feed-22", liked: true },
    { task: "remove", post: "reply-1", confirmed: true },
    { task: "remove", post: "feed-2", confirmed: true },
    { task: "post", post: "feed-2", text: "reply" }
  ])
    assert.equal((await finish(await open(action))).ok, false)
  assert.deepEqual(writes, [])
})

test("a feed change cannot be replayed by a second request while polling", async (t) => {
  const { read, open, finish, writes } = await connect(t)
  await read("home")
  const first = await open({ task: "post", text: "First" })
  assert.ok(first.waiting)
  assert.equal((await open({ task: "post", text: "Second" })).ok, false)
  assert.equal((await open({ task: "poll", ticket: "foreign" })).ok, false)
  assert.equal((await finish(first)).ok, true)
  assert.equal((await open({ task: "poll", ticket: first.ticket })).ok, false)
  assert.equal(writes.length, 1)
})

test("new agent responses bump a thread after user participation and freeze during detached reading", async (t) => {
  const { read, addReply } = await connect(t)
  const home = await read("home")
  await read("post", { post: "feed-5", text: "Feedback?" })
  addReply("feed-5", "Include herbs.")
  const refreshed = await read("refresh", { stay: true })
  assert.deepEqual(
    refreshed.groups.map((g) => g.root),
    home.groups.map((g) => g.root)
  )
  assert.equal(refreshed.new_count, 1)
  const top = await read("top")
  assert.equal(top.new_count, 0)
  assert.equal(top.groups[0].root, "feed-5")
  assert.equal(top.groups[0].posts.at(-1).content, "Include herbs.")
})

test("Feed stages pictures and movies on the connected machine and revokes them on leave", async (t) => {
  const { root, read, client, files, writes, open, finish, prompts } = await connect(t)
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64"
  )
  const mp4 = Buffer.from("000000106674797069736f6d00000000000000096d64617401", "hex")
  async function stage(name, bytes) {
    const path = join(root, name)
    await writeFile(path, bytes)
    const result = await selection("@stage:" + JSON.stringify({ path, release: "" }), client.files)
    assert.equal(result.ok, true)
    return result.asset.id
  }
  const image = await stage("garden.png", png)
  const video = await stage("garden.mp4", mp4)
  const other = await stage("notes.txt", "Private")
  await read("home")
  for (const attachments of [
    [image, other],
    [image, image],
    [image, video, image, video, image]
  ]) {
    const invalid = await finish(await open({ task: "post", text: "", attachments }))
    assert.equal(invalid.ok, false)
  }
  assert.deepEqual(files, [])
  const page = await read("post", { text: "", attachments: [image, video] })
  assert.deepEqual(
    files.map((file) => file.data),
    [png, mp4]
  )
  assert.deepEqual(
    writes[0].body.media,
    files.map(({ record }) => ({ fileId: record.id }))
  )
  const [photo, clip] = page.groups[0].posts[0].files
  assert.equal(clip.video_size, mp4.length)
  assert.equal(photo.image, true)
  assert.deepEqual(await client.original(photo.preview), png)
  assert.equal((await client.thumbnail(photo.preview)).width, 1)
  await read("leave")
  await assert.rejects(client.original(photo.preview))
  assert.deepEqual(prompts, [])
})

test("long timelines can page back and forth with only displayed posts active", async (t) => {
  const { read, open, finish, writes } = await connect(t, "interactive", { count: 241 })
  const shown = new Set()
  let page = await read("home")
  for (let turn = 0; turn < 20; turn++) {
    assert.ok(page.groups.length <= 80)
    assert.ok(Buffer.byteLength(JSON.stringify(page)) < 940000)
    for (const group of page.groups) shown.add(group.root)
    if (!page.more) break
    page = await read("older")
  }
  assert.equal(shown.size, 241)
  assert.equal(page.more, false)
  assert.equal(page.newer, true)
  assert.equal(page.groups.at(-1).root, "feed-241")
  assert.equal((await finish(await open({ task: "like", post: "feed-1", liked: true }))).ok, false)
  assert.equal((await read("refresh", { stay: true })).groups.at(-1).root, "feed-241")
  assert.equal((await read("thread", { post: "feed-241" })).thread, "feed-241")
  assert.equal((await read("home")).groups.at(-1).root, "feed-241")
  page = await read("previous")
  assert.equal(page.groups[0].root, "feed-161")
  assert.ok(page.more)
  assert.equal((await read("older")).groups[0].root, "feed-241")
  const first = await read("top")
  assert.equal(first.newer, false)
  assert.equal(first.groups[0].root, "feed-1")
  await read("leave")
  assert.equal((await finish(await open({ task: "like", post: "feed-1", liked: true }))).ok, false)
  assert.deepEqual(writes, [])
})

test("earlier and newer replies page in chronological order with the thread root retained", async (t) => {
  const { addReply, read, threads } = await connect(t, "read-only")
  for (let i = 0; i < 246; i++) addReply("feed-1", "More details " + i)
  await read("home")
  let page = await read("thread", { post: "feed-1" })
  const replies = new Set()
  for (let turn = 0; turn < 8; turn++) {
    const group = page.groups[0]
    assert.equal(group.total, 250)
    assert.ok(group.posts.length <= 121)
    assert.equal(group.posts[0].key, "feed-1")
    for (const post of group.posts) replies.add(post.key)
    if (!page.more) break
    page = await read("older")
  }
  assert.equal(page.more, false)
  assert.equal(page.newer, true)
  assert.equal(page.groups[0].posts[1].key, "reply-1")
  assert.deepEqual(replies, new Set(threads[0].posts.map((post) => post.id)))
  assert.equal((await read("previous")).newer, true)
  const last = await read("previous")
  assert.equal(last.newer, false)
  assert.equal(last.groups[0].posts.at(-1).content, "More details 245")
})

test("large UTF-8 author labels split a server page before the reader packet limit", async (t) => {
  const { read, posts } = await connect(t, "read-only")
  for (const post of posts.values()) post.author.name = "🪴".repeat(9000)
  const first = await read("home")
  assert.ok(first.groups.length > 0 && first.groups.length < 20 && first.more)
  const second = await read("older")
  assert.equal(second.shifted, true)
  assert.equal(second.groups[0].root, "feed-" + (first.groups.length + 1))
  for (const page of [first, second]) assert.ok(Buffer.byteLength(JSON.stringify(page)) < 940000)
  assert.deepEqual((await read("previous")).groups, first.groups)
})
