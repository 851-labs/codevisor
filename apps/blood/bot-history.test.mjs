import assert from "node:assert/strict"
import { test } from "node:test"

import { botHistory, botStamp } from "./bot-history.mjs"

const route = Object.freeze({
  id: "release-bot",
  session: "home-chat",
  workspace: "workspace-1",
  project: "project-1",
  server: "local",
  machine: "mac-1"
})

const image = Object.freeze({
  fileId: "9abc0000-1111-4222-8333-9999abcc0000",
  name: "🌱 Fern.png",
  kind: "image",
  mimeType: "image/png",
  sizeBytes: 52
})

function message(sequence, fields = {}) {
  return {
    id: "msg-" + sequence,
    sequence,
    sessionId: route.session,
    createdAt: "2026-10-18T09:00:01.000Z",
    sender: "bot",
    text: "Ready",
    ...fields
  }
}

function page(messages, fields = {}) {
  return { messages, hasMore: false, working: false, ...fields }
}

test("delivered lines follow sequence order without changing the source page", () => {
  const messages = Object.freeze([
    Object.freeze(message(7, { sender: "notice", text: "Stopped" })),
    Object.freeze(message(5, { id: "Reply_5", text: "Checking\r\nnow" })),
    Object.freeze(message(2, { sender: "user", text: "Check?", createdAt: "2026-10-18T09:02:00Z" }))
  ])
  const source = Object.freeze(page(messages, { working: true }))

  assert.deepEqual(botHistory(route, source), {
    route: "bot:release-bot",
    ok: true,
    lines: [
      {
        user: true,
        text: "Check?",
        message: "msg-2",
        stamp: botStamp(new Date(messages[2].createdAt))
      },
      { user: false, text: "Checking\nnow", message: "Reply_5" },
      { user: false, text: "Stopped", message: "msg-7", notice: true }
    ],
    following: true,
    truncated: false
  })
})

test("an empty history is valid and older history is independent of working state", () => {
  assert.deepEqual(botHistory(route, page([])), {
    route: "bot:release-bot",
    ok: true,
    lines: [],
    following: false,
    truncated: false
  })

  const older = botHistory(route, page([message(33)], { hasMore: true }))
  assert.equal(older.truncated, true)
  assert.equal(older.following, false)
})

test("a reply keeps the quoted words in place without quote metadata or links", () => {
  const quote =
    '<codevisor-quote role="assistant" message="earlier:1" sent="2026-10-18T08:00:00Z">' +
    "第一行\nA < B — https://example.test/source.</codevisor-quote>"
  const messages = [
    message(1, { sender: "user", text: "About " + quote + " — why?" }),
    message(2, { text: "See [notes](docs/notes.md#L5) and [the guide](https://example.test/a)." }),
    message(3, { sender: "notice", text: "Missing " + image.fileId + " at file:///private/file" })
  ]

  assert.deepEqual(botHistory(route, page(messages)).lines, [
    {
      user: true,
      message: "msg-1",
      stamp: botStamp(new Date(messages[0].createdAt)),
      text: "About “第一行\nA < B — https://example.test/source.” — why?"
    },
    { user: false, message: "msg-2", text: "See notes and the guide." },
    { user: false, message: "msg-3", notice: true, text: "Missing … at Link" }
  ])
})

test("file-only prompts and embedded bot files expose only inert ChatFile labels", () => {
  const photo = Object.freeze({ ...image, path: "/private/local.png", preview: "hidden" })
  const file = {
    fileId: "doc-1",
    name: "Résumé.pdf",
    kind: "file",
    mimeType: "application/pdf",
    sizeBytes: 30
  }
  const target = "https://attachments.codevisor.invalid/" + image.fileId
  const messages = [
    message(1, { sender: "user", text: "", attachments: Object.freeze([photo]) }),
    message(2, {
      text: "Export doc-1 ![photo](" + target + "?name=secret)",
      attachments: [photo, file]
    }),
    message(3, {
      text: "![Photo](" + target + ")",
      attachments: [{ ...photo, name: photo.fileId + ".png" }]
    })
  ]

  assert.deepEqual(botHistory(route, page(messages)).lines, [
    {
      user: true,
      message: "msg-1",
      stamp: botStamp(new Date(messages[0].createdAt)),
      text: "",
      files: [{ id: "", name: "🌱 Fern.png", image: false }]
    },
    {
      user: false,
      message: "msg-2",
      text: "Export …",
      files: [
        { id: "", name: "🌱 Fern.png", image: false },
        { id: "", name: "Résumé.pdf", image: false }
      ]
    },
    { user: false, message: "msg-3", text: "", files: [{ id: "", name: "….png", image: false }] }
  ])
})

test("only route.session identifies the bot chat, even when no messages arrived", () => {
  const { session, ...withoutSession } = route
  const stale = { ...withoutSession, sessionId: session }
  assert.throws(() => botHistory(stale, page([])), /bot route/)
  assert.throws(() => botHistory({ ...route, id: "bad\nroute" }, page([])), /bot route/)
  assert.throws(() => botHistory(route, page([message(1, { sessionId: route.id })])), /source/)
  assert.throws(() => botHistory(route, page([message(1, { sessionId: undefined })])), /source/)
})

test("conflicting ownership on the page or any row rejects the entire conversation", () => {
  const owner = {
    botId: route.id,
    sessionId: route.session,
    projectId: route.project,
    workspaceId: route.workspace,
    serverId: route.server
  }
  const first = message(1)
  const valid = page([first, message(2, owner)], owner)
  assert.equal(botHistory(route, valid).lines.length, 2)

  for (const key of Object.keys(owner)) {
    const mismatch = { ...owner, [key]: "other" }
    assert.throws(() => botHistory(route, page([], mismatch)), /source/, key)
    const mixed = page([first, message(2, mismatch)], owner)
    assert.throws(() => botHistory(route, mixed), /source/, key)
  }
})

test("message IDs must be unique regardless of case and sequences cannot collide", () => {
  const first = message(1)
  for (const second of [message(2, { id: "MSG-1" }), message(2, { sequence: 1 })]) {
    assert.throws(() => botHistory(route, page([first, second])), /Duplicate bot message/)
  }
})

test("malformed pages, agent transcripts and thread envelopes are refused", () => {
  for (const source of [
    null,
    { items: [], session: { id: route.session } },
    { messages: [], hasMore: false },
    page("messages"),
    page([], { working: 1 }),
    page([], { hasMore: "false" }),
    page([], { hasMore: true }),
    page([message(1)], { threadId: "other" }),
    page([null])
  ]) {
    assert.throws(() => botHistory(route, source), /bot/)
  }
})

test("invalid and non-delivered messages cannot masquerade as bot replies", () => {
  for (const fields of [
    { id: "" },
    { id: "file:other" },
    { id: "x".repeat(129) },
    { sequence: 0 },
    { sequence: 1.5 },
    { sequence: Number.MAX_SAFE_INTEGER + 1 },
    { createdAt: null },
    { createdAt: "2026-02-30T00:00:00Z" },
    { sender: "assistant" },
    { sender: "agent" },
    { role: "assistant" },
    { delivery: "pending" },
    { textResource: { itemId: "secret" } },
    { text: null },
    { text: " \n" },
    { text: "bad\0text" },
    { text: "\ud800" },
    { text: "<codevisor-event>private</codevisor-event>" },
    { text: '<codevisor-quote role="user" message="secret">unfinished' }
  ]) {
    const source = page([message(1, fields)])
    assert.throws(() => botHistory(route, source), /bot/, JSON.stringify(fields))
  }
})

test("unsafe, duplicate or excessive attachment labels fail closed", () => {
  for (const attachments of [
    {},
    [null],
    [image, { ...image, fileId: image.fileId.toUpperCase() }],
    [{ ...image, fileId: "" }],
    [{ ...image, kind: "video" }],
    [{ ...image, mimeType: null }],
    [{ ...image, sizeBytes: -1 }],
    [{ ...image, name: " " }],
    [{ ...image, name: "../hidden" }],
    [{ ...image, name: "one\\two" }],
    [{ ...image, name: "bad\nname" }],
    [{ ...image, name: "test\u202egnp" }],
    [{ ...image, name: "é".repeat(128) }],
    Array.from({ length: 11 }, (_, i) => ({ ...image, fileId: "file-" + i }))
  ]) {
    assert.throws(() => botHistory(route, page([message(1, { attachments })])), /attachment/)
  }
})

test("clipping respects the UTF-8 budget and leaves extended graphemes whole", () => {
  const exact = "🪴".repeat(2048)
  const prefix = "é".repeat(4091)
  const messages = [message(1, { text: exact }), message(2, { text: prefix + "👩🏽‍💻 done" })]
  const history = botHistory(route, page(messages))

  assert.equal(history.lines[0].text, exact)
  assert.equal(history.lines[1].text, prefix + "…")
  assert.equal(history.truncated, true)
})

test("a full page of escaped text and labels fits the private reader including its newline", () => {
  const text = '"'.repeat(8192)
  const attachments = Array.from({ length: 10 }, (_, i) => ({
    ...image,
    fileId: "picture-" + i,
    name: '"'.repeat(255)
  }))
  const messages = Array.from({ length: 32 }, (_, i) => message(i + 1, { text, attachments }))
  const history = botHistory(route, page(messages))

  assert.equal(history.lines.length, 32)
  assert.equal(history.lines.at(-1).files.length, 10)
  assert.equal(history.truncated, false)
  assert.ok(Buffer.byteLength(JSON.stringify(history) + "\n") < 2 ** 20)
})

test("message count, individual source bytes and total source bytes are bounded", () => {
  const tooMany = Array.from({ length: 33 }, (_, i) => message(i + 1))
  const full = "🪴".repeat(16384)
  const tooLarge = Array.from({ length: 16 }, (_, i) => message(i + 1, { text: full }))

  assert.throws(() => botHistory(route, page(tooMany)), /conversation/)
  assert.throws(() => botHistory(route, page([message(1, { text: full + "!" })])), /too large/)
  assert.throws(() => botHistory(route, page([...tooLarge, message(17)])), /too large/)
})

test("bot moments start after more than fifteen minutes and use local calendar days", () => {
  const now = new Date(2026, 3, 4, 13)
  const yesterday = new Date(2026, 3, 3, 23, 56)
  const today = new Date(2026, 3, 4, 0, 11)
  const later = new Date(today.getTime() + 15 * 60 * 1000 + 1)
  const old = new Date(2026, 3, 1)
  const messages = [old, yesterday, today, later].map((date, i) =>
    message(i + 1, { createdAt: date.toISOString() })
  )
  const { lines } = botHistory(route, page(messages), now)
  assert.equal(
    lines[0].stamp,
    old.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
  )
  assert.equal(
    lines[1].stamp,
    "Yesterday " + yesterday.toLocaleTimeString(undefined, { timeStyle: "short" })
  )
  assert.equal(lines[2].stamp, undefined)
  assert.equal(
    lines[3].stamp,
    "Today " + later.toLocaleTimeString(undefined, { timeStyle: "short" })
  )
})

test("authored identifiers and plain web addresses remain readable without exposing attachment URLs", () => {
  const code = "bdea747e-0902-40d9-8246-2f8683364025"
  const note = code + " https://example.test/notes?a=1"
  const files = "https://attachments.codevisor.invalid/" + image.fileId + "?name=secret"
  const messages = ["user", "bot"].map((sender, i) =>
    message(i + 1, { text: note + " " + files, sender })
  )
  assert.deepEqual(
    botHistory(route, page(messages)).lines.map((line) => line.text),
    [note + " Link", note + " Link"]
  )
})
