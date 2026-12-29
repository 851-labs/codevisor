import assert from "node:assert/strict"
import { PassThrough, Readable } from "node:stream"
import { test } from "node:test"

import { serveReader } from "./reader.mjs"

const launch = '{"navigation":{}}'
const sessionId = "Chat_7-z"
const request = `history:${sessionId}:15`
const page = {
  route: sessionId,
  ok: true,
  before: "15",
  lines: [
    { user: true, text: "Earlier\nquestion" },
    { user: false, text: "Earlier reply" }
  ]
}

test("fragmented history and split CRLF preserve the route, page and reply order", async () => {
  const sidebar = { route: "@sidebar", ok: true }
  const earlier = { route: sessionId, ok: true, before: "3", lines: [] }
  const chunks = ["his", "tory:Cha", "t_7-z:1", "5\r", "\n@sidebar\nhistory:Chat_7-z:3\n"]
  const { calls, replies } = await exchange(chunks, (route) => {
    if (route === "@sidebar") return sidebar
    if (route === "history:Chat_7-z:3") return earlier
    return page
  })

  assert.deepEqual(calls, [request, "@sidebar", "history:Chat_7-z:3"])
  assert.deepEqual(replies, [page, sidebar, earlier])
})

test("history accepts the shortest and longest IDs and positive safe cursor bounds", async () => {
  const bounds = [
    { id: "-", before: "1" },
    { id: "A_9-".repeat(32), before: "9007199254740991" }
  ]
  for (const { id, before } of bounds) {
    const route = `history:${id}:${before}`
    const reply = { route: id, ok: true, before, lines: [] }
    const { calls, replies } = await exchange([route + "\n"], () => reply)
    assert.deepEqual(calls, [route])
    assert.deepEqual(replies, [reply])
  }
})

test("a rejected history open keeps the request route and allows the next page", async () => {
  const missing = "history:missing:24"
  const { calls, replies } = await exchange([`${missing}\n${request}\n`], (route) => {
    if (route === missing) throw new Error("unavailable")
    return page
  })

  assert.deepEqual(calls, [missing, request])
  assert.deepEqual(replies, [{ route: missing, ok: false, lines: [] }, page])
})

test("history rejects noncanonical, nonpositive and unsafe cursors before open", async () => {
  const cursors = [
    "",
    "0",
    "-1",
    "+15",
    "015",
    "15.0",
    "1.5",
    "1e2",
    "0xf",
    "1_5",
    " 15",
    "15 ",
    "15\t",
    "15x",
    "１５",
    "NaN",
    "Infinity",
    "9007199254740992",
    "9007199254740993",
    "1".repeat(17)
  ]
  for (const before of cursors) await assertRejected(`history:chat:${before}`)
})

test("history rejects empty, overlong and mistyped session IDs before open", async () => {
  const ids = [
    "",
    "a".repeat(129),
    "..",
    "../chat",
    "..\\chat",
    "chat/next",
    "chat.next",
    "chat next",
    " chat",
    "chat ",
    "chât",
    "chat%2Fnext"
  ]
  for (const id of ids) await assertRejected(`history:${id}:15`)
})

test("history requires the exact prefix, separators and field count", async () => {
  const invalid = [
    "@history:chat:15",
    "History:chat:15",
    "history:",
    "history:chat",
    "history/chat/15",
    "history|chat|15",
    "history chat 15",
    "history:chat/15",
    "history/chat:15",
    "history:bot:chat:15",
    "history:chat::15",
    "history:chat:15:",
    "history:chat:15:16",
    "history:chat:15?limit=5",
    "history:chat:1\r5"
  ]
  for (const route of invalid) await assertRejected(route)
})

test("a later fragment can invalidate a history route before open", async () => {
  const lineLimit = 1024 * 1024
  await assertRejected(request, ":extra\r")
  await assertRejected(request, "0".repeat(lineLimit + 1 - request.length))
})

test("EOF discards a history route without a final newline", async () => {
  for (const tail of ["", "\r"]) {
    const { calls, replies, ended } = await exchange([request + tail])
    assert.deepEqual(calls, [])
    assert.deepEqual(replies, [])
    assert.equal(ended, false)
  }
})

async function assertRejected(line, continuation) {
  const suffix = "\n@sidebar\n"
  const chunks = continuation === undefined ? [line + suffix] : [line, continuation + suffix]
  const { calls, replies, ended } = await exchange(chunks)
  const label = JSON.stringify(line)
  assert.deepEqual(calls, [], label)
  assert.deepEqual(replies, [], label)
  assert.equal(ended, true, label)
}

async function exchange(chunks, respond = () => page) {
  const incoming = Readable.from(chunks)
  const outgoing = new PassThrough()
  const calls = []
  const received = []
  outgoing.on("data", (chunk) => received.push(chunk))

  async function open(route) {
    calls.push(route)
    return respond(route)
  }

  try {
    await serveReader(launch, open, {}, incoming, outgoing)
    const lines = Buffer.concat(received).toString().split("\n")
    assert.equal(lines.shift(), launch)
    assert.equal(lines.pop(), "")
    const replies = lines.map((line) => JSON.parse(line))
    return { calls, replies, ended: outgoing.writableEnded }
  } finally {
    incoming.destroy()
    outgoing.destroy()
  }
}
