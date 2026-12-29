import assert from "node:assert/strict"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"

import { createdAt, later, sessionId } from "./delivery-fixture.mjs"
import { attachments, fileIds } from "./prompt-fixture.mjs"
import { queuedServer } from "./queue-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const posixOnly = { skip: process.platform === "win32" }
const text = "Compare the notes."
const [, original] = attachments
const notes = { name: original.name, data: Buffer.alloc(original.sizeBytes, "n") }
const context = { name: "context.txt", data: Buffer.from("Keep this upload.") }
const upload = (file) => "POST /v1/files?name=" + file.name
const failure = (reason) => ({ route: "@queue", ok: false, reason })

for (const [slot, file] of [
  [1, notes],
  [2, context]
]) {
  const title = "a 422 needs a fresh edit ticket to reupload only " + file.name
  test(title, posixOnly, async (t) => {
    const chat = await connect(t)
    const reject = (body) => missing(body.attachments[slot].fileId)
    const retry = await failedPatch(chat, reject, "rejected")
    const previous = chat.patches()[0].attachments
    await writeFile(join(chat.root, file.name), "Changed since staging.")

    await save(chat, retry, [upload(file)])
    const replacement = uploaded(chat, file)
    assert.notEqual(replacement.fileId, previous[slot].fileId)
    assert.deepEqual(chat.patches()[1], { text, attachments: previous.with(slot, replacement) })
  })
}

test("a 422 for a retained original never triggers an upload on retry", posixOnly, async (t) => {
  const chat = await connect(t)
  const retry = await failedPatch(chat, () => missing(original.fileId), "rejected")

  await save(chat, retry, [])
  assert.deepEqual(chat.patches()[1], chat.patches()[0])
})

for (const [issue, response] of [
  ["a 422 naming an unrelated file", () => missing(fileIds[0])],
  ["a 503 naming a submitted file", (body) => ({ ...missingNotes(body), status: 503 })]
]) {
  test(issue + " leaves the edit unconfirmed and both uploads reusable", posixOnly, async (t) => {
    const chat = await connect(t)
    const retry = await failedPatch(chat, response, "unconfirmed")

    await save(chat, retry, [])
    assert.deepEqual(chat.patches()[1], chat.patches()[0])
  })
}

test("losing the PATCH reply after saving cannot repeat the edit", posixOnly, async (t) => {
  const chat = await connect(t)
  chat.patchMock.mockImplementationOnce((body) => {
    chat.applyPatch(body)
    return { disconnect: true }
  })

  const page = await expectFailure(chat, chat.request, "unconfirmed")
  expectFirstPatch(chat)
  assert.deepEqual(chat.queue[0].attachments, chat.patches()[0].attachments)
  assert.notEqual(page.queue_edits[0].version, chat.version)
  assert.equal(page.prompts[0].files, chat.request.files.length)
})

test("a false upload receipt blocks PATCH and is never reused", posixOnly, async (t) => {
  let kind = "file"
  const chat = await connect(t, () => kind)
  const retry = await failedPatch(chat, missingNotes, "rejected")
  const before = chat.writes()
  kind = "image"

  const page = await expectFailure(chat, retry, "upload")
  assert.deepEqual(chat.writes(), [...before, upload(notes)])
  assert.equal(chat.files.at(-1).record.kind, "image")
  assert.equal(page.queue_edits[0].version, chat.version)
  assert.deepEqual(chat.queue[0].attachments, attachments)

  kind = "file"
  await save(chat, { ...retry, ticket: page.queue_action }, [upload(notes)])
  assert.deepEqual(chat.patches()[1], expectedPatch(chat))
})

for (const [issue, respond] of [
  ["a receipt and queue that both reuse the expired file ID", staleFile],
  ["a matching receipt when the queue still has the expired file ID", falseEcho],
  ["a receipt and queue with an older edit timestamp", staleTime]
]) {
  test("a replacement cannot be confirmed by " + issue, posixOnly, async (t) => {
    const chat = await connect(t)
    const retry = await failedPatch(chat, missingNotes, "rejected")
    const before = chat.writes()
    chat.patchMock.mockImplementationOnce((body) => respond(chat, body))

    await expectFailure(chat, retry, "unconfirmed")
    assert.deepEqual(chat.writes(), [...before, upload(notes), chat.patch])
    assert.deepEqual(chat.detail.promptQueue, chat.queue)
    const [first, second] = chat.patches()
    assert.deepEqual(second, expectedPatch(chat))
    assert.notEqual(second.attachments[1].fileId, first.attachments[1].fileId)
  })
}

async function connect(t, uploadKind) {
  const items = [{ text, attachments, createdAt, updatedAt: later }]
  const server = await queuedServer(t, { items, uploadKind })
  const client = await managedClient(server.home, "interactive")
  t.after(() => client.close())
  const { request, version } = await openEdit(server, client)
  assert.deepEqual(server.writes(), [])

  const patch = "PATCH /v1/sessions/" + sessionId + "/queue/" + request.item
  const applyPatch = server.routes[patch]
  const patchMock = t.mock.method(server.routes, patch).mock
  const patches = () => patchMock.calls.map((call) => call.arguments[0])
  return { ...server, client, request, version, patch, applyPatch, patchMock, patches }
}

async function openEdit(server, client) {
  const page = await client.open(sessionId)
  const target = { session: sessionId, item: server.queue[0].id, ticket: page.queue_action }
  assert.match(target.ticket, /^\S+$/)
  const version = page.queue_edits[0].version
  assert.match(version, /^\S+$/)

  const opened = await client.queue({ ...target, action: "open" })
  assert.equal(opened.ok, true)
  const [, retained] = opened.queue_files
  assert.equal(retained.name, original.name)

  const added = await stage(server, client, notes)
  const other = await stage(server, client, context)
  const files = [retained.id, added, other]
  const request = { ...target, action: "edit", text, files }
  return { request, version }
}

async function stage({ root }, client, { name, data }) {
  const path = join(root, name)
  await writeFile(path, data)
  const asset = await client.files.stage(path)
  return asset.id
}

function missing(fileId) {
  return { status: 422, body: { error: "Unknown attachment file: " + fileId } }
}

function missingNotes(body) {
  return missing(body.attachments[1].fileId)
}

async function failedPatch(chat, response, reason) {
  const before = structuredClone(chat.queue)
  chat.patchMock.mockImplementationOnce(response)
  const page = await expectFailure(chat, chat.request, reason)
  expectFirstPatch(chat)
  assert.deepEqual(chat.queue, before)
  assert.equal(page.queue_edits[0].version, chat.version)
  return { ...chat.request, ticket: page.queue_action }
}

async function expectFailure({ client, writes }, request, reason) {
  assert.deepEqual(await client.queue(request), failure(reason))
  const dispatched = writes()
  assert.deepEqual(await client.queue(request), failure("changed"))

  const page = await client.open(sessionId)
  assert.match(page.queue_action, /^\S+$/)
  assert.notEqual(page.queue_action, request.ticket)
  assert.deepEqual(await client.queue(request), failure("changed"))
  assert.deepEqual(writes(), dispatched)
  return page
}

function expectFirstPatch(chat) {
  const writes = chat.writes()
  assert.equal(writes.pop(), chat.patch)
  assert.deepEqual(writes.toSorted(), [upload(context), upload(notes)])
  assert.deepEqual(chat.patches(), [expectedPatch(chat)])
}

function expectedPatch(chat) {
  return { text, attachments: [original, uploaded(chat, notes), uploaded(chat, context)] }
}

function uploaded({ files }, { name, data }) {
  const file = files.findLast(({ record }) => record.name === name)
  assert.ok(file, name)
  assert.deepEqual(file.data, data)
  const fileId = file.record.id
  return { fileId, name, mimeType: "text/plain", sizeBytes: data.length, kind: "file" }
}

async function save(chat, request, uploads) {
  const before = chat.writes()
  const reply = await chat.client.queue(request)
  assert.equal(reply.ok, true)
  assert.equal(reply.ticket, request.ticket)
  assert.match(reply.queue_version, /^\S+$/)
  assert.notEqual(reply.queue_version, chat.version)

  const page = await chat.client.open(sessionId)
  assert.equal(page.queue_edits[0].version, reply.queue_version)
  assert.deepEqual(chat.queue[0].attachments, chat.patches()[1].attachments)
  assert.deepEqual(chat.writes(), [...before, ...uploads, chat.patch])
}

function staleFile(chat) {
  return chat.applyPatch(chat.patches()[0])
}

function falseEcho(chat, body) {
  const receipt = staleFile(chat)
  return { ...receipt, body: { ...receipt.body, attachments: body.attachments } }
}

function staleTime(chat, body) {
  const receipt = chat.applyPatch(body)
  receipt.body.updatedAt = createdAt
  chat.detail.promptQueue = structuredClone(chat.queue)
  return receipt
}
