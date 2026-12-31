import assert from "node:assert/strict"
import test from "node:test"

import { threadBump } from "./feed-records.mjs"
import { feedReplica, feedReplicas, mergeFeeds } from "./feed-replicas.mjs"

const user = { kind: "user", handle: "user", name: "You" }

function at(hour) {
  return new Date(Date.UTC(2026, 0, 1, hour)).toISOString()
}

function post(id, hour, machine = "A", parent, author) {
  return {
    id,
    machineId: machine,
    rootId: parent?.rootId ?? id,
    ...(parent && { replyToId: parent.id }),
    author: author ?? {
      kind: "agent",
      name: "Ada",
      handle: "ada",
      machineId: machine,
      agentId: "ada"
    },
    createdAt: at(hour),
    text: "Post " + id,
    mentions: [],
    media: [],
    likes: []
  }
}

function thread(...posts) {
  return { rootId: posts[0].id, posts, bumpedAt: threadBump(posts) }
}

function site(machine, histories) {
  const reads = []
  const pages = new Map(histories)
  const source = {
    machine,
    reads,
    pages,
    async verify() {
      if (source.inactive) throw new Error("Offline")
    },
    async get(path) {
      reads.push(path)
      if (source.inactive) throw new Error("Offline")
      if (path.startsWith("feed/posts/")) {
        const id = path.split("/")[2]
        for (const page of pages.values()) {
          for (const row of page.threads) {
            if (row.posts.some((item) => item.id === id)) return structuredClone(row)
          }
        }
        throw Object.assign(new Error("Deleted"), { status: 404 })
      }
      const url = new URL(path, "http://example.test")
      assert.equal(url.searchParams.get("limit"), "20")
      const before = url.searchParams.get("before") ?? ""
      assert(pages.has(before))
      return structuredClone(pages.get(before))
    }
  }
  return source
}

function pair() {
  const newer = post("new", 9)
  const mid = post("mid", 5)
  const old = post("old", 1, "B")
  const a = site("A", [
    ["", { threads: [thread(newer)], next: at(9) }],
    [at(9), { threads: [thread(mid), thread(old)] }]
  ])
  const b = site("B", [["", { threads: [thread(newer), thread(old)] }]])
  const merged = feedReplicas(a, () => [b])
  return { a, b, newer, mid, old, merged }
}

function ids(page) {
  return page.threads.map((row) => row.rootId)
}

test("a merged Feed waits for the newest outstanding cursor before revealing older duplicate threads", async () => {
  const { a, b, old, merged } = pair()
  const first = await merged.refresh(20)
  assert.deepEqual(ids(first), ["new"])
  assert.equal(first.more, true)
  assert.throws(() => merged.destination(old))
  const second = await merged.refresh(40, true)
  assert.deepEqual(ids(second), ["new", "mid", "old"])
  assert.equal(second.more, false)
  assert.equal(a.reads[1], "feed?limit=20&before=" + encodeURIComponent(at(9)))
  assert.equal(b.reads.length, 1)
  assert.equal(merged.destination(old), a)
  assert.equal(merged.destination(old, true), b)
  assert.equal(merged.destination(), a)
})

test("an answer after user participation on another machine bumps exactly one conversation", async () => {
  const { a, b, newer, mid, old, merged } = pair()
  await merged.refresh(20)
  await merged.refresh(40, true)
  const q = post("question", 10, "A", old, user)
  const answer = post("answer", 11, "B", q)
  a.pages.set("", { threads: [thread(newer), thread(mid), thread(old, q)] })
  b.pages.set("", { threads: [thread(newer), thread(old, answer)] })
  const fresh = await merged.refresh(40)
  assert.deepEqual(ids(fresh), ["old", "new", "mid"])
  const group = fresh.threads[0]
  assert.equal(group.bumpedAt, at(11))
  assert.deepEqual(group.posts, [old, q, answer])
  assert.deepEqual(await merged.open(old), group)
  assert.equal(merged.destination(q, true), a)
  assert.equal(merged.destination(answer, true), b)
  b.pages.set("", { threads: [thread(old, q, answer), thread(newer)] })
  assert.deepEqual((await merged.refresh(40)).threads[0], group)
})

test("deleting a reply or thread tombstones stale copies while retaining unrelated posts", async () => {
  const { old, merged, b, newer } = pair()
  await merged.refresh(20)
  await merged.refresh(40, true)
  const answer = post("late", 12, "B", old)
  b.pages.set("", { threads: [thread(newer), thread(old, answer)] })
  await merged.refresh(40)
  merged.save(b, { removed: answer })
  assert.deepEqual((await merged.refresh(40)).threads.at(-1).posts, [old])
  merged.save(b, { removed: old })
  assert.deepEqual(ids(await merged.refresh(40)), ["new", "mid"])
  assert.throws(() => merged.destination(old))
})

test("a single machine dropping a post relinquishes only its own claim", async () => {
  const { a, b, old, merged, newer } = pair()
  await merged.refresh(20)
  await merged.refresh(40, true)
  b.pages.set("", { threads: [thread(newer)] })
  const page = await merged.refresh(40)
  assert.deepEqual(ids(page), ["new", "mid", "old"])
  assert.equal(merged.destination(old, true), a)
  b.inactive = true
  assert.deepEqual(ids(await merged.refresh(40)), ids(page))
  assert.deepEqual(merged.available(), [a])
  a.inactive = true
  await assert.rejects(merged.refresh(40))
})

test("a conflicting post cannot replace an established route or submit through a new source", async () => {
  const { a, b, old, merged, newer } = pair()
  await merged.refresh(20)
  await merged.refresh(40, true)
  b.pages.set("", { threads: [thread(newer), thread({ ...old, text: "Changed" })] })
  await assert.rejects(merged.refresh(40))
  await assert.rejects(merged.open(old))
  assert.equal(merged.destination(old), a)
  assert.equal(merged.destination(old, true), b)
  await assert.rejects(feedReplicas(a, () => [a]).refresh(20))
})

test("reordered duplicates, likes and changing the active detail view preserve source identity", async () => {
  const { a, b, old, merged } = pair()
  await merged.refresh(20)
  await merged.refresh(40, true)
  merged.save(a, { saved: { ...old, likes: [user] } })
  const after = post("follow", 12, "B", old, user)
  const result = { thread: thread(old, after) }
  merged.save(b, result)
  assert.equal(merged.destination(after), b)
  assert.deepEqual(result.thread.posts[0].likes, [user])
  assert.deepEqual(result.thread.posts[1], after)
  assert.equal(await merged.peek(), Date.parse(at(9)))
  assert.equal(merged.destination(after), b)
  merged.clear()
  assert.throws(() => merged.destination(after))
})

test("server order and exact cursor progress are required even across pages", async () => {
  const { a, old, newer } = pair()
  const first = await feedReplica(a)
  a.pages.set(at(9), { threads: [thread(newer), thread(old)] })
  await assert.rejects(feedReplica(a, first, true))
  a.pages.set("", { threads: [thread(old), thread(newer)] })
  await assert.rejects(feedReplica(a))
  const other = site("B", [])
  await assert.rejects(feedReplica(other, first, true))
  assert.throws(() => mergeFeeds([first, first], new Set(), 20))
})

test("one holder ending early keeps deep rows outside the latest covered interval", async () => {
  const { a, mid, old } = pair()
  const initial = await feedReplica(a)
  const oldest = await feedReplica(a, initial, true)
  const update = await feedReplica(a, oldest)
  assert.equal(update.next, undefined)
  assert.deepEqual(update.threads.get(mid.id), thread(mid))
  assert.deepEqual(update.threads.get(old.id), thread(old))
})

test("two simultaneous pages at the same timestamp retain every distinct post", async () => {
  const roots = Array.from({ length: 40 }, (_, i) =>
    thread(post("id" + (99 - i), 9, i < 20 ? "A" : "B"))
  )
  const a = site("A", [["", { threads: roots.slice(0, 20) }]])
  const b = site("B", [["", { threads: roots.slice(20) }]])
  const merged = feedReplicas(a, () => [b])
  const first = await merged.refresh(20)
  assert.equal(first.more, true)
  assert.deepEqual(first.threads, roots.slice(0, 20))
  const next = await merged.refresh(40, true)
  assert.deepEqual(next.threads, roots)
  assert.equal(next.more, false)
})

test("refresh keeps the last visible row on screen while new threads wait above it", async () => {
  const old = Array.from({ length: 20 }, (_, i) => thread(post("thread-" + i, 20 - i)))
  const a = site("A", [["", { threads: old }]])
  const b = site("B", [["", { threads: [] }]])
  const merged = feedReplicas(a, () => [b])
  const start = await merged.refresh(20)
  const newest = thread(post("newest", 22, "B"))
  b.pages.set("", { threads: [newest] })
  const keep = new Set(start.threads.map((item) => item.rootId))
  const frozen = await merged.refresh(20, false, false, keep)
  assert.deepEqual(frozen.threads, [newest, ...old])
  assert.equal(frozen.more, false)
  assert.equal(merged.destination(old.at(-1).posts[0]), a)
})
