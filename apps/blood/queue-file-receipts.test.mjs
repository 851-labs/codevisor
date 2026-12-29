import assert from "node:assert/strict"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

import { later, mirrorTranscript, sessionId } from "./delivery-fixture.mjs"
import { queuedServer } from "./queue-fixture.mjs"
import { submission } from "./reader.mjs"
import { selection } from "./staging.mjs"
import { managedClient } from "./worktree.mjs"

const posixOnly = { skip: process.platform === "win32" }
const sessionPath = "/v1/sessions/" + sessionId
const icon = "codevisor-icon.png"
const favicon = "favicon.png"
const caption = "Review the icon."
const revised = "Compare both icons.\nKeep the café label."
const upload = (name) => "POST /v1/files?name=" + name
const initialWrites = [upload(icon), "POST " + sessionPath + "/prompt"]

test(
  "adding a photo confirms the exact revised caption and ordered uploads",
  posixOnly,
  async (t) => {
    const chat = await queuedPhoto(t)
    const request = await openEdit(chat)
    const added = await stage(chat.client, favicon)
    await edit(chat, { ...request, text: revised, files: [...request.files, added] })

    const expected = [photo(chat, 0, icon), photo(chat, 1, favicon)]
    assert.deepEqual(chat.patches, [{ text: revised, attachments: expected }])
    drain(chat)
    await expectHistory(chat, revised, expected)
    assert.deepEqual(chat.writes(), [...initialWrites, upload(favicon), chat.patch])
  }
)

test(
  "removing the last photo confirms the caption without removing the send",
  posixOnly,
  async (t) => {
    const chat = await queuedPhoto(t)
    const request = await openEdit(chat)
    await edit(chat, { ...request, files: [] })

    assert.deepEqual(chat.patches, [{ text: caption, attachments: [] }])
    assert.equal(chat.queue[0].attachments, undefined)
    drain(chat)
    await expectHistory(chat, caption, [])
    assert.deepEqual(chat.writes(), [...initialWrites, chat.patch])
  }
)

test("a swapped photo in one history copy leaves the local edit pending", posixOnly, async (t) => {
  const chat = await queuedPhoto(t)
  const first = await openEdit(chat)
  const added = await stage(chat.client, favicon)
  await edit(chat, { ...first, files: [...first.files, added] })
  const second = await openEdit(chat)
  await edit(chat, { ...second, files: [second.files[1]] })

  const original = photo(chat, 0, icon)
  const replacement = photo(chat, 1, favicon)
  assert.deepEqual(chat.patches, [
    { text: caption, attachments: [original, replacement] },
    { text: caption, attachments: [replacement] }
  ])
  drain(chat)
  const echo = chat.detail.items.at(-1)
  const correct = echo.attachments
  echo.attachments = [{ ...replacement, fileId: original.fileId }]
  await expectReceipt(chat, "queued")

  echo.attachments = correct
  advance(chat)
  await expectHistory(chat, caption, [replacement])
  assert.deepEqual(chat.writes(), [...initialWrites, upload(favicon), chat.patch, chat.patch])
})

test(
  "a PATCH that substitutes the original photo cannot revise the local receipt",
  posixOnly,
  async (t) => {
    const chat = await queuedPhoto(t, (body, original) => ({ ...body, attachments: [original] }))
    const request = await openEdit(chat)
    const added = await stage(chat.client, favicon)
    const reply = await chat.client.queue({ ...request, files: [added] })
    assert.deepEqual(chat.patches, [{ text: caption, attachments: [photo(chat, 1, favicon)] }])
    assert.deepEqual(reply, { route: "@queue", ok: false, reason: "unconfirmed" })
    await expectReceipt(chat, "queued")

    drain(chat)
    await expectHistory(chat, caption, [photo(chat, 0, icon)])
    assert.deepEqual(chat.writes(), [...initialWrites, upload(favicon), chat.patch])
  }
)

async function queuedPhoto(t, change = (body) => body) {
  const server = await queuedServer(t, { uploadKind: () => "image" })
  const client = await managedClient(server.home, "interactive")
  t.after(() => client.close())
  const { queue_ticket: item } = await client.open(sessionId)
  assert.match(item, /^\S+$/)
  const files = [await stage(client, icon)]
  const request = {
    session: sessionId,
    ticket: item,
    text: caption,
    files,
    delivery: "queue",
    retry: false
  }
  const reply = await submission("@send:" + JSON.stringify(request), client.submit)
  assert.deepEqual(reply, {
    route: "@send",
    ok: true,
    ticket: item,
    delivery: "accepted",
    delivered: "queued"
  })
  const original = photo(server, 0, icon)
  assert.deepEqual(server.prompts[0].attachments, [original])

  const patch = "PATCH " + sessionPath + "/queue/" + item
  const apply = server.routes[patch]
  const patches = []
  server.routes[patch] = (body, context) => {
    patches.push(body)
    return apply(change(body, original), context)
  }
  return { ...server, client, item, patch, patches }
}

async function stage(client, name) {
  const path = fileURLToPath(new URL("../www/public/" + name, import.meta.url))
  const staged = await selection("@stage:" + JSON.stringify({ path, release: "" }), client.files)
  assert.equal(staged.ok, true)
  return staged.asset.id
}

function photo(chat, index, name) {
  const { record, data } = chat.files[index]
  return { fileId: record.id, name, mimeType: "image/png", sizeBytes: data.length, kind: "image" }
}

async function openEdit(chat, owned = true) {
  const { queue_action: ticket } = await expectReceipt(chat, "queued")
  assert.match(ticket, /^\S+$/)
  const target = { session: sessionId, ticket, item: chat.item }
  const reply = await chat.client.queue({ ...target, action: "open" })
  assert.equal(reply.ok, true)
  assert.equal(reply.queue_text, caption)
  assert.equal(reply.queue_owned, owned ? true : undefined)
  assert.equal(reply.queue_files[0].picture, true)
  const files = reply.queue_files.map((file) => file.id)
  return { ...target, action: "edit", text: caption, files }
}

async function edit(chat, request) {
  const reply = await chat.client.queue(request)
  assert.equal(reply.ok, true)
  const fresh = await expectReceipt(chat, "queued")
  assert.equal(reply.queue_version, fresh.queue_edits[0].version)
  assert.equal(reply.queue_owned, true)
  assert.equal(fresh.prompts[0].text, request.text)
  assert.equal(fresh.prompts[0].files, request.files.length)
}

async function expectReceipt({ client, item }, result) {
  const page = await client.open(sessionId)
  assert.deepEqual(page.receipts, [{ ticket: item, result }])
  assert.equal(page.confirmed, result === "confirmed" ? item : undefined)
  assert.equal(page.edited, result === "edited" ? item : undefined)
  assert.equal(page.withdrawn, undefined)
  return page
}

async function expectHistory(chat, text, attachments) {
  const page = await expectReceipt(chat, "confirmed")
  const line = page.lines.at(-1)
  assert.equal(line.outgoing, chat.item)
  assert.equal(line.text, text)
  assert.deepEqual(
    (line.files ?? []).map(({ id, name, image }) => ({ id, name, image })),
    attachments.map(({ fileId: id, name }) => ({ id, name, image: true }))
  )
}

function drain(chat) {
  const { detail, queue } = chat
  const { id: messageId, text, attachments } = queue.shift()
  const [prompt, answer] = detail.items
  Object.assign(answer, { isGenerating: false, endedAt: later, stopReason: "end_turn" })
  const sequence = answer.sequence + 1
  detail.items.push({
    ...prompt,
    id: "c47a85d6-f42f-4a4c-a210-40740ac59424",
    sequence,
    createdAt: later,
    messageId,
    clientActionId: chat.prompts[0].clientActionId,
    text,
    attachments
  })
  detail.promptQueue = []
  detail.nextAfter = "after:" + sequence
  mirrorTranscript(detail)
  advance(chat)
}

function advance({ detail, navigation }) {
  detail.eventCursor++
  navigation.eventCursor++
}

test(
  "an external replacement with identical metadata cannot take ownership of a local photo",
  posixOnly,
  async (t) => {
    const chat = await queuedPhoto(t)
    const previous = await openEdit(chat)
    const changed = chat.queue[0]
    changed.attachments[0].fileId = "1ff3b618-3e6d-4430-85a9-2d1ec0461b66"
    changed.updatedAt = new Date(Date.parse(changed.updatedAt) + 1).toISOString()
    chat.detail.promptQueue = structuredClone(chat.queue)
    chat.detail.eventCursor++
    chat.navigation.eventCursor++

    const request = await openEdit(chat, false)
    assert.notDeepEqual(request.files, previous.files)
    const reply = await chat.client.queue({ ...request, text: revised })
    assert.equal(reply.ok, true)
    assert.equal(reply.queue_owned, undefined)
    drain(chat)
    await expectReceipt(chat, "edited")
  }
)
