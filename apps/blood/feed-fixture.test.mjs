import assert from "node:assert/strict"
import { test } from "node:test"

import { sessionId } from "./delivery-fixture.mjs"
import { feedServer } from "./feed-fixture.mjs"
import { projectNavigation } from "./workspaces.mjs"

const timeline = "/v1/feed?limit=20"
const posts = "/v1/feed/posts"
const cursor = "/v1/events/cursor"

async function fixture(t, options) {
  const server = await feedServer(t, options)
  const origin = "http://127.0.0.1:" + server.record.port

  async function request(path, method = "GET", body, status = 200) {
    const init = { method, redirect: "error", signal: t.signal }
    if (body !== undefined) {
      init.headers = { "Content-Type": "application/json" }
      init.body = JSON.stringify(body)
    }
    const response = await fetch(origin + path, init)
    const text = await response.text()
    assert.equal(response.status, status, method + " " + path + " " + text)
    if (status === 204) return assert.equal(text, "")
    if (response.headers.get("content-type") === "text/event-stream") return text
    return JSON.parse(text)
  }

  async function events(since) {
    const stream = await request("/v1/events?since=" + since)
    if (!stream) return []
    return stream
      .trimEnd()
      .split("\n\n")
      .map((frame) => {
        const [id, kind, data] = frame.split("\n")
        const event = JSON.parse(data.slice("data: ".length))
        assert.equal(id, "id: " + event.id)
        assert.equal(kind, "event: " + event.kind)
        return event
      })
  }

  return { ...server, request, events }
}

test("the first two pages lead from Fern's discussion to the Aurora workspace chat", async (t) => {
  const { request, threads, people, posts: byId } = await fixture(t)
  const [flag] = (await request("/v1/feature-flags")).flags
  assert.equal(flag.enabled, true)
  const first = await request(timeline)
  assert.equal(first.threads.length, 20)
  assert.equal(first.next, first.threads.at(-1).bumpedAt)
  const last = await request(timeline + "&before=" + encodeURIComponent(first.next))
  assert.deepEqual(
    last.threads.map((thread) => thread.rootId),
    ["feed-21", "feed-22"]
  )
  assert.equal(Object.hasOwn(last, "next"), false)
  assert.deepEqual([...first.threads, ...last.threads], threads)
  assert.equal(byId.size, 25)

  const [discussion, other] = first.threads
  assert.equal(discussion.posts.length, 4)
  const [root, herbs, question, answer] = discussion.posts
  assert.equal(root.id, "feed-1")
  assert.equal(question.author.kind, "user")
  assert.equal(answer.replyToId, question.id)
  assert.equal(discussion.bumpedAt, answer.createdAt)
  assert.deepEqual(await request(posts + "/reply-2"), discussion)
  assert.deepEqual(root.mentions, [herbs.author])
  assert.ok(root.text.includes("@" + herbs.author.handle))
  assert.deepEqual(await request("/v1/feed/people"), { people })
  assert.deepEqual(people, [question.author, root.author, herbs.author])

  const [bot] = await request("/v1/bots")
  assert.equal(bot.name, "Fern")
  assert.equal(root.author.botId, bot.id)
  assert.equal(root.author.agentId, bot.sessionId)
  const botChat = await request("/v1/sessions/" + bot.sessionId)
  assert.equal(botChat.session.workspaceId, bot.workspaceId)
  const agent = other.posts[0].author
  assert.equal(agent.kind, "agent")
  assert.equal(agent.agentId, sessionId)
  const info = await request("/v1/info")
  const listing = await request("/v1/navigation")
  assert.equal(agent.machineId, info.id)
  const { routes } = projectNavigation(info, listing)
  assert.equal(routes.get(agent.agentId).workspaceId, "workspace")
  const chat = await request("/v1/sessions/" + agent.agentId)
  assert.equal(chat.session.title, agent.name)
})

test("only an answer after a user post bumps the thread, and deleting it restores the order", async (t) => {
  const { request, threads, addReply, writes, posts: byId } = await fixture(t, { count: 2 })
  const original = threads[1].bumpedAt
  const note = addReply("feed-2", "The bench is in place.")
  assert.equal(threads[1].bumpedAt, original)
  const body = {
    id: "ask",
    text: "  @Fern @fern and @Unknown, is there shade?  ",
    mentions: [note.author],
    replyToId: note.id
  }
  const created = await request(posts, "POST", body, 201)
  assert.equal(created.post.id, "ask")
  assert.equal(created.post.text, body.text.trim())
  assert.deepEqual(created.post.mentions, [note.author])
  assert.deepEqual(created.pinged, ["fern"])
  assert.deepEqual(created.unknownMentions, ["unknown"])
  assert.equal(threads[1].bumpedAt, original)

  const reply = addReply("ask", "Yes, the canopy covers the bench.")
  assert.equal(reply.author.kind, "bot")
  assert.equal(reply.rootId, "feed-2")
  assert.equal(reply.replyToId, "ask")
  assert.ok(reply.createdAt > created.post.createdAt)
  assert.deepEqual(writes, [{ method: "POST", path: posts, body, status: 201 }])
  const [top] = (await request(timeline)).threads
  assert.equal(top.rootId, "feed-2")
  assert.equal(top.bumpedAt, reply.createdAt)
  assert.deepEqual(await request(posts + "/" + reply.id), top)

  await request(posts + "/" + reply.id, "DELETE", undefined, 204)
  assert.equal(byId.has(reply.id), false)
  assert.equal(threads[1].bumpedAt, original)
  await request(posts + "/feed-2", "DELETE", undefined, 204)
  assert.deepEqual(
    threads.map((thread) => thread.rootId),
    ["feed-1"]
  )
  assert.equal(byId.has(note.id), false)
  await request(posts + "/ask", "GET", undefined, 404)
  assert.throws(() => addReply("ask", "Late answer"), /Post not found/)
})

test("event replay preserves post snapshots, likes and deletes across cursor boundaries", async (t) => {
  const { request, events, writes, addReply } = await fixture(t, { count: 0 })
  assert.deepEqual(await request(timeline), { threads: [] })
  const { cursor: start } = await request(cursor)
  const body = { text: "Can we plant roses?", media: [], mentions: [] }
  const { post } = await request(posts, "POST", body, 201)
  assert.equal(post.id, "post-1")
  assert.equal(post.rootId, post.id)
  assert.equal(Object.hasOwn(post, "replyToId"), false)
  const path = posts + "/" + post.id
  const like = path + "/like"
  await request(like, "PUT", { liked: true })
  assert.deepEqual(writes.at(-1), { method: "PUT", path: like, body: { liked: true }, status: 200 })
  const liked = await request(like, "PUT", { liked: true })
  assert.deepEqual(liked.likes, [post.author])
  const removed = await request(like, "PUT", { liked: false })
  assert.deepEqual(removed.likes, [])
  const { cursor: through } = await request(cursor)
  const answer = addReply(post.id, "Yes, along the fence.")
  await request(path, "DELETE", undefined, 204)

  const all = await events(start)
  assert.deepEqual(
    all.map((event) => event.payload.change.type),
    ["post", "like", "like", "like", "post", "deleted"]
  )
  for (const [index, event] of all.entries()) {
    assert.equal(event.id, start + index + 1)
    assert.equal(event.previousEventId, event.id - 1)
    assert.equal(event.kind, "feed.changed")
    assert.equal(event.subjectId, "feed")
  }
  assert.deepEqual(all[0].payload.change.post, post)
  assert.deepEqual(all[1].payload.change.like, {
    postId: post.id,
    by: post.author,
    liked: true,
    at: all[1].createdAt
  })
  assert.equal(all[3].payload.change.like.liked, false)
  assert.deepEqual(await events(through), all.slice(-2))
  assert.deepEqual(all.at(-2).payload.change.post, answer)
  assert.equal(all.at(-1).payload.change.postId, post.id)
  assert.equal((await request("/v1/navigation")).eventCursor, all.at(-1).id)
  assert.deepEqual(await events(all.at(-1).id), [])
  assert.deepEqual(writes.at(-1), { method: "DELETE", path, body: undefined, status: 204 })
})

test("rejected posts and retries do not publish extra changes or resurrect a deleted root", async (t) => {
  const { request, events, posts: byId } = await fixture(t, { count: 0 })
  const { cursor: start } = await request(cursor)
  await request(posts, "POST", { text: "   " }, 422)
  await request(posts, "POST", { text: "🌱".repeat(281) }, 422)
  await request(posts, "POST", { text: "Hello", replyToId: "missing" }, 404)
  const body = { id: "draft", text: "🌱".repeat(280) }
  await request(posts, "POST", body, 201)
  await request(posts, "POST", body, 201)
  assert.equal(byId.size, 1)
  await request(posts + "/draft", "DELETE", undefined, 204)
  await request(posts, "POST", body, 201)
  assert.equal(byId.size, 0)
  assert.deepEqual(
    (await events(start)).map((event) => event.payload.change.type),
    ["post", "deleted"]
  )
})

test("turning on Feed updates the flag and its sync entry together", async (t) => {
  const { request, events } = await fixture(t, { enabled: false })
  const path = "/v1/feature-flags"
  const { cursor: start } = await request(cursor)
  const [off] = (await request(path)).flags
  assert.equal(off.id, "feed")
  assert.equal(off.enabled, false)
  const enabled = await request(path + "/feed", "PUT", { enabled: true })
  assert.equal(enabled.enabled, true)
  assert.deepEqual(await request(path), { flags: [enabled] })
  const [event] = await events(start)
  assert.equal(event.kind, "sync.changed")
  assert.deepEqual(event.payload, await request("/v1/sync/feature-flags"))
  assert.equal(event.payload.entries[0].value, true)
})
