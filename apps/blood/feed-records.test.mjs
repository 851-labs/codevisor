import assert from "node:assert/strict"
import { test } from "node:test"

import {
  feedPage,
  feedPeople,
  feedPerson,
  feedPost,
  feedThread,
  sameFeedPerson
} from "./feed-records.mjs"

const user = { kind: "user", handle: "user", name: "You" }
const local = "machine-0c1c57f1-322c-4e3a-a661-7784fa125735"
const agent = {
  kind: "agent",
  handle: "修正_2-fix",
  name: "Fix /v1/feed 🧑🏽‍💻",
  agentId: "chat-a",
  machineId: local,
  harnessId: "codex"
}
const bot = {
  kind: "bot",
  handle: "scout",
  name: "Scout",
  agentId: "chat-b",
  machineId: "studio",
  botId: "bot-scout",
  harnessId: "claude-code"
}
const image = {
  fileId: "file-1",
  name: "成果 🖼️.png",
  mimeType: "image/png",
  sizeBytes: 10,
  sha256: "a1".repeat(32)
}
const video = {
  fileId: "file-2",
  name: "demo.mov",
  mimeType: "video/quicktime",
  sizeBytes: 500 * 1024 * 1024,
  sha256: "b2".repeat(32)
}

function at(milliseconds) {
  return new Date(Date.UTC(2028, 1, 29) + milliseconds).toISOString()
}

function post(id, author, time) {
  return {
    id,
    rootId: id,
    machineId: author.machineId ?? local,
    author,
    text: "Status?",
    media: [],
    mentions: [],
    likes: [],
    createdAt: at(time)
  }
}

function reply(id, parent, author, time) {
  return { ...post(id, author, time), rootId: parent.rootId, replyToId: parent.id }
}

const root = post("24fcaefc-9a82-48e1-8ebe-087244c5222e", agent, 0)
const question = reply("ask", root, user, 1)
const answer = reply("answer", question, bot, 2)

function thread(first, replies = [], bumpedAt = first.createdAt) {
  return { rootId: first.id, posts: [first, ...replies], bumpedAt }
}

function rejects(parse, value) {
  assert.throws(() => parse(value), { name: "Error", message: "Invalid feed record" })
}

test("people use the first description of each machine and session, regardless of kind", () => {
  const renamed = { ...agent, machineId: bot.machineId, agentId: bot.agentId }
  const other = { ...renamed, machineId: local }
  assert.equal(sameFeedPerson(renamed, bot), true)
  assert.equal(sameFeedPerson(other, bot), false)
  assert.equal(sameFeedPerson(user, agent), false)
  assert.equal(sameFeedPerson(user, { ...user, name: "Me" }), true)

  const people = [user, bot, renamed, other, agent, user]
  assert.deepEqual(feedPeople({ people, next: "ignored" }), { people: [user, bot, other, agent] })
  assert.deepEqual(feedPeople({ people: [] }), { people: [] })
  rejects(feedPeople, people)
  rejects(feedPeople, { people: [bot, { ...bot, harnessId: null }] })
})

test("person records need valid identities and Unicode mention handles", () => {
  const minimal = { kind: "bot", handle: "bot", name: "Bot", machineId: local, agentId: "bot-1" }
  assert.deepEqual(feedPerson({ ...minimal, path: "ignored" }), minimal)
  for (const invalid of [
    null,
    [],
    { ...user, handle: "someone" },
    { ...user, machineId: local },
    { ...user, agentId: "chat" },
    { ...user, harnessId: "codex" },
    { ...agent, kind: "guest" },
    { ...agent, agentId: "" },
    { ...agent, botId: "wrong-kind" },
    { ...agent, machineId: "machine/abc" },
    { ...bot, botId: null },
    { ...bot, harnessId: "name?query" },
    { ...agent, handle: "@double" },
    { ...agent, handle: "two words" },
    { ...agent, name: "  " },
    { ...agent, name: "bad\nline" },
    { ...agent, name: "bad\ud800" }
  ])
    rejects(feedPerson, invalid)
  assert.throws(() => sameFeedPerson({}, {}), /Invalid feed record/)
})

test("pages copy only API fields through every level and deduplicate likes and mentions independently", () => {
  const extra = { privateData: "ignored" }
  const original = {
    ...root,
    text: "@scout check this",
    mentions: [bot],
    likes: [user, bot],
    media: [image]
  }
  const raw = {
    ...original,
    ...extra,
    author: { ...agent, ...extra },
    mentions: [{ ...bot, ...extra }, bot],
    likes: [user, { ...bot, ...extra }, user],
    media: [{ ...image, ...extra }]
  }
  const result = feedPage({ threads: [{ ...thread(raw), ...extra }], ...extra })
  assert.deepEqual(result, { threads: [thread(original)] })
  raw.author.name = "changed"
  raw.media[0].name = "changed"
  assert.deepEqual(result.threads[0].posts[0], original)
})

test("post text counts Unicode scalars and preserves code, whitespace inside prose and emoji", () => {
  const text =
    "👩🏽‍💻 git diff -- apps/a.ts\r\n\tif (x < 3 && y > 4) return '/tmp/a'\nhttps://example.test/@v1"
  assert.equal(feedPost({ ...root, text }).text, text)
  const limit = "🦐".repeat(280)
  assert.equal(feedPost({ ...root, text: limit }).text, limit)
  for (const invalid of [
    limit + "!",
    "e\u0301".repeat(141),
    "",
    " ",
    " trailing ",
    "x\u0000y",
    "x\u202ey",
    "x\udfff",
    "x\ry",
    123
  ])
    rejects(feedPost, { ...root, text: invalid })
})

test("media-only posts allow four images or videos with verified metadata shapes", () => {
  const media = [image, video, { ...image, fileId: "file-3" }, { ...video, fileId: "file-4" }]
  assert.deepEqual(feedPost({ ...root, text: "", media }).media, media)
  rejects(feedPost, { ...root, media: [...media, { ...image, fileId: "file-5" }] })
  rejects(feedPost, { ...root, media: [image, image] })
  for (const invalid of [
    { fileId: "../file" },
    { name: "../x.png" },
    { name: "x\\y.png" },
    { name: "a\u202e.png" },
    { mimeType: "text/plain" },
    { mimeType: "image/" },
    { mimeType: "video/mp4; charset=utf8" },
    { sha256: "abc" },
    { sha256: "z".repeat(64) },
    { sizeBytes: 0 },
    { sizeBytes: 2.5 },
    { sizeBytes: video.sizeBytes + 1 }
  ])
    rejects(feedPost, { ...root, media: [{ ...image, ...invalid }] })
})

test("posts validate UTC dates, root and reply links, author origin and required collections", () => {
  for (const invalid of [
    { id: "a/b", rootId: "a/b" },
    { rootId: "other" },
    { replyToId: "other" },
    { replyToId: null },
    { rootId: "other", replyToId: root.id },
    { rootId: "other", replyToId: "../parent" },
    { machineId: "wrong" },
    { createdAt: "2027-02-29T00:00:00.000Z" },
    { createdAt: "2028-02-29T00:00:00+01:00" },
    { createdAt: "2028-02-29" },
    { author: null },
    { mentions: [null] },
    { media: {} },
    { likes: [user, { ...bot, machineId: "" }] },
    { likes: Array(1) }
  ])
    rejects(feedPost, { ...root, ...invalid })
  for (const key of Object.keys(root)) {
    const partial = { ...root }
    delete partial[key]
    rejects(feedPost, partial)
  }
})

test("only answers strictly after the first user bump a thread, even across deleted replies", () => {
  const tied = reply("note", root, bot, 1)
  const later = reply("later", root, agent, 3)
  const last = reply("last", later, user, 4)
  const before = thread(root, [question, tied])
  const after = thread(root, [question, tied, answer, later, last], at(3))
  const deleted = thread(root, [answer, later, last])
  assert.equal(feedThread(before).bumpedAt, at(0))
  assert.equal(feedThread(after).bumpedAt, at(3))
  assert.deepEqual(
    feedThread(deleted).posts.map((item) => item.id),
    [root.id, "answer", "later", "last"]
  )
  rejects(feedThread, { ...after, bumpedAt: at(4) })
  rejects(feedThread, { ...deleted, bumpedAt: at(3) })
})

test("a user root still bumps when sibling answers have the same missing parent", () => {
  const first = post("first", user, 0)
  const missing = reply("gone", first, user, 1)
  const replies = [reply("a", missing, agent, 2), reply("b", missing, bot, 3)]
  const result = feedThread(thread(first, replies, at(3)))
  assert.deepEqual(
    result.posts.map((item) => item.replyToId),
    [undefined, "gone", "gone"]
  )
  rejects(feedThread, thread(first, replies, at(2)))
})

test("threads reject missing roots, inconsistent ownership, repeated IDs and forward links", () => {
  const tied = reply("Z", root, agent, 1)
  const valid = thread(root, [tied, question])
  assert.equal(feedThread(valid).posts[1].id, "Z")
  for (const invalid of [
    { ...valid, posts: [] },
    { ...valid, posts: [question] },
    { ...valid, rootId: "wrong" },
    thread(root, [question, tied]),
    thread(root, [answer, question], at(2)),
    thread(root, [question, { ...answer, id: question.id }], at(2)),
    thread(root, [{ ...question, rootId: "wrong" }]),
    thread(root, [{ ...question, replyToId: answer.id }, answer], at(2))
  ])
    rejects(feedThread, invalid)
})

test("pages follow descending bump and binary root ID order with the last bump as cursor", () => {
  const first = thread(root, [question, answer], at(2))
  const second = thread(post("a", user, 1))
  const third = thread(post("Z", user, 1))
  const threads = [first, second, third]
  assert.deepEqual(feedPage({ threads, next: at(1) }), { threads, next: at(1) })
  assert.deepEqual(feedPage({ threads: [] }), { threads: [] })
  for (const invalid of [
    { threads: [second, first] },
    { threads: [third, second] },
    { threads: [first, first] },
    { threads: [first, thread(post(question.id, user, 1))] },
    { threads: [thread(root, [{ ...question, replyToId: "a" }, answer], at(2)), second] },
    { threads: [second, thread(root, [{ ...question, replyToId: "a" }])] },
    { threads, next: at(2) },
    { threads, next: null },
    { threads: [], next: at(0) }
  ])
    rejects(feedPage, invalid)
})

test("the 20-thread page limit never truncates long reply chains", () => {
  const replies = []
  let parent = root
  for (let i = 1; i <= 10000; i++) {
    parent = reply("reply-" + i, parent, agent, i)
    replies.push(parent)
  }
  const threads = Array.from({ length: 19 }, (_, i) => thread(post("post-" + i, user, 19 - i)))
  threads.push(thread(root, replies))
  const page = feedPage({ threads, next: at(0) })
  assert.equal(page.threads.at(-1).posts.length, 10001)
  assert.equal(page.threads.at(-1).posts.at(-1).id, "reply-10000")
  rejects(feedPage, { threads: [thread(post("extra", user, 20)), ...threads] })
})
