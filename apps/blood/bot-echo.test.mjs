import assert from "node:assert/strict"
import { test } from "node:test"

import { botAnchor, botEcho } from "./bot-echo.mjs"
import { attachments } from "./prompt-fixture.mjs"

const createdAt = "2026-10-18T09:00:01.000Z"
const route = Object.freeze({
  id: "atlas",
  session: "atlas-chat",
  project: "atlas-project",
  workspace: "atlas-home",
  server: "local",
  machine: "mac",
  botCreated: createdAt,
  sessionCreated: createdAt,
  workspaceCreated: createdAt,
  projectCreated: createdAt,
  state: "active",
  archivedAt: ""
})
const ticket = "a1234567-1234-4567-89ab-123456789abc"
const text = "  Read [notes](docs/notes.md)\n\tKeep λ.  "
const body = Object.freeze({ text, messageId: ticket, clientActionId: ticket })

function message(sequence, fields = {}) {
  return {
    id: "row-" + sequence,
    sessionId: route.session,
    sequence,
    sender: "bot",
    text: "Ready",
    createdAt,
    ...fields
  }
}

function echo(sequence, fields) {
  return message(sequence, { id: ticket, sender: "user", text, ...fields })
}

function rows(first, last) {
  return Array.from({ length: last - first + 1 }, (_, index) => message(first + index))
}

function page(messages = [], hasMore = false) {
  return { messages, hasMore, working: false }
}

function fileEcho(refs) {
  return page([echo(1, { text: "", attachments: refs })])
}

function pending(original = page()) {
  return { route, ticket, body, anchor: botAnchor(route, original) }
}

async function check(entry, current, expected, earlier = [], cursors = []) {
  const calls = []
  const result = await botEcho(entry, current, async (before) => {
    calls.push(before)
    return earlier[calls.length - 1]
  })
  assert.equal(result, expected)
  assert.deepEqual(calls, cursors)
}

test("the anchor keeps the newest raw message independently of its source", async () => {
  const home = { ...route }
  const latest = message(2, { attachments: structuredClone(attachments) })
  const original = page([latest, message(1)])
  const unchanged = structuredClone(original)
  const anchor = botAnchor(home, original)

  assert.equal(anchor.id, "row-2")
  assert.equal(anchor.sequence, 2)
  assert.ok(Object.isFrozen(anchor))
  assert.deepEqual(original, unchanged)
  latest.text = "Replaced"
  latest.attachments[0].name = "changed.png"
  home.session = "other"

  const entry = { route, ticket, body, anchor }
  await check(entry, unchanged, "missing")
  await check(entry, original, "conflict")
  assert.deepEqual(anchor.attachments, attachments)
  assert.ok(Object.isFrozen(anchor.attachments))
  assert.ok(Object.isFrozen(anchor.attachments[0]))
})

test("a baseline requires an active home and a valid raw conversation window", () => {
  assert.throws(() => botAnchor({ ...route, state: "archived" }, page()), /bot/i)
  for (const invalid of [
    { items: [], session: { id: route.session } },
    { ...page(), botId: route.session },
    page([message(1, { sessionId: route.id })]),
    page([message(0)]),
    page([message(1), message(2, { id: "ROW-1" })]),
    page([message(1, { attachments: [attachments[0], attachments[0]] })]),
    page(rows(1, 33)),
    page([], true)
  ])
    assert.throws(() => botAnchor(route, invalid), /bot/i)
})

test("an empty baseline is distinct from a lost anchor and starts recovery at one", async () => {
  const entry = pending()
  assert.equal(entry.anchor.sequence, 0)
  await check(entry, page(), "missing")
  await check({ ...entry, anchor: undefined }, page(), "conflict")
  const damaged = { ...entry.anchor, sequence: undefined }
  await check({ ...entry, anchor: damaged }, page([message(1)]), "conflict")
  await check(entry, page([echo(1)]), "confirmed")
  await check(entry, page([echo(0)]), "conflict")
  await check(entry, page([echo(1)], true), "conflict")
  await check(entry, page([echo(2)]), "conflict")
  await check(entry, page([message(2)]), "conflict")
  await check(entry, page(rows(2, 33), true), "confirmed", [page([echo(1)])], [2])
})

test("an unsent ticket can be missing but cannot already have an echo", async () => {
  const entry = { ...pending(page([message(1)])), body: undefined }
  await check(entry, page([message(1)]), "missing")
  await check(entry, page([message(1), echo(2)]), "conflict")
  await check(entry, page([echo(2), ...rows(3, 33)], true), "conflict")
})

test("the action and message must still use the original ticket even without an echo", async () => {
  const entry = pending()
  for (const change of [
    { messageId: "other" },
    { clientActionId: "other" },
    { clientActionId: undefined },
    { text: "" },
    { attachments: [null] }
  ])
    await check({ ...entry, body: { ...body, ...change } }, page(), "conflict")
})

test("only the exact raw user message confirms the send", async () => {
  const entry = pending(page([message(1)]))
  const delivered = { ...page([message(1), echo(2), message(3)]), working: true }
  await check(entry, delivered, "confirmed")
  await check(entry, page([message(1), echo(2, { id: "another-send" })]), "missing")

  for (const change of [
    { id: ticket.toUpperCase() },
    { sender: "bot" },
    { sender: "notice" },
    { text: text.trim() },
    { text: text.replace("[notes](docs/notes.md)", "notes") },
    { attachments },
    { sessionId: route.id },
    { botId: "another-bot" }
  ])
    await check(entry, page([echo(2, change), ...rows(3, 33)], true), "conflict")
})

test("file-only echoes preserve the uploaded references and their order", async () => {
  const entry = { ...pending(), body: { ...body, text: "", attachments } }
  await check(entry, fileEcho(structuredClone(attachments)), "confirmed")
  for (const refs of [
    undefined,
    attachments.toReversed(),
    [attachments[0]],
    [attachments[0], { ...attachments[1], sizeBytes: 49 }]
  ])
    await check(entry, fileEcho(refs), "conflict")
})

test("older history can have gaps and bot files with server-assigned IDs", async () => {
  const file = { ...attachments[1], fileId: "doc-1" }
  const previous = [message(1), message(3, { attachments: [file] })]
  const entry = pending(page(previous))
  await check(entry, page([...structuredClone(previous), echo(4)]), "confirmed")
  await check(entry, page([...previous, echo(5)]), "conflict")
})

test("another home cannot reuse even an empty baseline", async () => {
  const entry = pending()
  for (const change of [
    { id: "other" },
    { machine: "another-mac" },
    { sessionCreated: "2026-10-19T09:00:01.000Z" }
  ])
    await check({ ...entry, route: { ...route, ...change } }, page(), "conflict")
})

test("recovery checks the original anchor even when the newest page has the echo", async () => {
  const original = page(rows(2, 33), true)
  const entry = pending(original)
  const newest = page([echo(66), ...rows(67, 97)], true)
  const middle = page(rows(34, 65), true)
  await check(entry, newest, "confirmed", [middle, original], [66, 34])

  const replacement = page([...rows(2, 32), message(33, { id: "replacement" })], true)
  await check(entry, newest, "conflict", [middle, replacement], [66, 34])
})

test("the first page containing the anchor settles both older echoes and absence", async () => {
  const entry = pending(page(rows(1, 32)))
  const newest = page(rows(35, 66), true)
  const earlier = page([...rows(3, 33), echo(34)], true)
  await check(entry, newest, "confirmed", [earlier], [35])
  await check(entry, newest, "missing", [page(rows(3, 34), true)], [35])
})

test("neither a rollback nor a modified anchor proves continuity", async () => {
  const anchor = message(2, { attachments })
  const entry = pending(page([message(1), anchor]))
  await check(entry, page(), "conflict")
  await check(entry, page([message(1)]), "conflict")
  await check(entry, page([message(1), echo(3)]), "conflict")
  await check(entry, page([anchor, echo(4)]), "conflict")
  for (const change of [
    { sender: "user" },
    { createdAt: "2026-10-18T09:00:02.000Z" },
    { text: "Edited" },
    { attachments: attachments.toReversed() }
  ])
    await check(entry, page([message(1), { ...anchor, ...change }, echo(3)]), "conflict")
})

test("a ticket or ID from the baseline cannot be reused outside the visible page", async () => {
  const latest = page(rows(2, 33), true)
  await check(pending(page([echo(1), message(2)])), latest, "conflict")
  const entry = pending(page([message(1), message(2)]))
  const reused = page([message(3, { id: "ROW-1" }), ...rows(4, 34)], true)
  await check(entry, reused, "conflict")
})

test("a damaged or unrelated earlier page stops recovery at its cursor", async () => {
  const entry = pending(page([message(1)]))
  const newest = page([...rows(34, 64), echo(65)], true)
  const prior = page(rows(2, 33), true)
  for (const invalid of [
    page(),
    newest,
    page(rows(1, 32)),
    page(rows(3, 34), true),
    page(rows(2, 33)),
    page([...rows(3, 31), message(33)], true),
    { ...prior, workspaceId: "other" },
    page([message(2, { sessionId: "other" }), ...rows(3, 33)], true),
    page([message(2, { id: "ROW-34" }), ...rows(3, 33)], true),
    page([echo(2), ...rows(3, 33)], true)
  ])
    await check(entry, newest, "conflict", [invalid], [34])
})

test("unavailable history cannot establish absence", async () => {
  const entry = pending(page([message(1)]))
  const newest = page(rows(2, 33), true)
  assert.equal(await botEcho(entry, newest), "conflict")
  const calls = []
  const unavailable = async (before) => {
    calls.push(before)
    throw new Error("Unavailable")
  }
  assert.equal(await botEcho(entry, newest, unavailable), "conflict")
  assert.deepEqual(calls, [2])
})

test("recovery reads at most six older pages and skips an unreachable anchor", async () => {
  const entry = pending()
  const earlier = [161, 129, 97, 65, 33].map((first) => page(rows(first, first + 31), true))
  earlier.push(page([echo(1), ...rows(2, 32)]))
  const cursors = [193, 161, 129, 97, 65, 33]
  await check(entry, page(rows(193, 224), true), "confirmed", earlier, cursors)
  await check(entry, page(rows(194, 225), true), "conflict")

  const short = [7, 6, 5, 4, 3, 2].map((sequence) => page([message(sequence)], true))
  await check(entry, page([echo(8)], true), "conflict", short, [8, 7, 6, 5, 4, 3])
})
