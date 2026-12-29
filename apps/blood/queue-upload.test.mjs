import assert from "node:assert/strict"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"

import { sessionId } from "./delivery-fixture.mjs"
import { attachments, fileIds } from "./prompt-fixture.mjs"
import { queuedServer } from "./queue-fixture.mjs"
import { selection } from "./staging.mjs"
import { managedClient } from "./worktree.mjs"

const posixOnly = { skip: process.platform === "win32" }
const caption = "Review these files."
const upload = "POST /v1/files?name=changes.txt"
const contents = (name) => Buffer.from("Review " + name + " for café names.\n")

test("adding a file with unchanged text keeps both originals", posixOnly, async (t) => {
  const chat = await connect(t)
  const patch = t.mock.method(chat.routes, chat.patch)
  const request = await openEdit(chat)
  await stage(chat, "other-draft.txt")
  const added = await stage(chat, "changes.txt")
  request.files.push(added)
  assert.deepEqual(chat.writes(), [])

  const reply = await chat.client.queue(request)
  assert.equal(reply.ok, true)
  assert.deepEqual(chat.writes(), [upload, chat.patch])
  const extra = uploadedReference(chat, "changes.txt")
  assert.notEqual(extra.fileId, added)
  const expected = [...attachments, extra]
  assert.deepEqual(patch.mock.calls[0].arguments[0], { text: caption, attachments: expected })
  assert.deepEqual(chat.queue[0].attachments, expected)

  const fresh = await chat.client.open(sessionId)
  assert.match(fresh.queue_action, /\S/)
  assert.notEqual(fresh.queue_action, request.ticket)
  assert.equal(fresh.prompts[0].files, expected.length)
  assert.match(fresh.queue_edits[0].version, /\S/)
  assert.deepEqual(reply, {
    route: "@queue",
    ok: true,
    ticket: request.ticket,
    queue_version: fresh.queue_edits[0].version
  })
})

test("a file-only edit replaces the originals in the requested order", posixOnly, async (t) => {
  const chat = await connect(t, { text: "" })
  const request = await openEdit(chat)
  const first = await stage(chat, "first.txt")
  const second = await stage(chat, "second.txt")
  const files = [second, first]

  const reply = await chat.client.queue({ ...request, files })
  assert.equal(reply.ok, true)
  assert.equal(chat.files.length, 2)
  assert.equal(chat.queue[0].text, "")
  assert.deepEqual(chat.queue[0].attachments, [
    uploadedReference(chat, "second.txt"),
    uploadedReference(chat, "first.txt")
  ])
})

for (const mode of ["omitted", "explicit"]) {
  test("clearing the caption keeps originals with " + mode + " files", posixOnly, async (t) => {
    const chat = await connect(t)
    const request = await openEdit(chat)
    if (mode === "omitted") delete request.files
    request.text = ""

    const reply = await chat.client.queue(request)
    assert.equal(reply.ok, true)
    assert.deepEqual(chat.writes(), [chat.patch])
    assert.equal(chat.queue[0].text, "")
    assert.deepEqual(chat.queue[0].attachments, attachments)
  })
}

test("dropping one original needs neither a new caption nor an upload", posixOnly, async (t) => {
  const chat = await connect(t)
  const request = await openEdit(chat)
  const reply = await chat.client.queue({ ...request, files: [request.files[1]] })
  assert.equal(reply.ok, true)
  assert.deepEqual(chat.writes(), [chat.patch])
  assert.deepEqual(chat.queue[0].attachments, [attachments[1]])
})

test("invalid edits never upload even the valid part of a selection", posixOnly, async (t) => {
  const chat = await connect(t)
  const added = await stage(chat, "changes.txt")
  const released = await stage(chat, "removed.txt")
  await chat.client.files.release(released)

  for (const [reason, change] of [
    ["unchanged text and files", (files) => ({ files })],
    ["empty prompt", () => ({ text: "", files: [] })],
    ["unsafe text", (files) => ({ text: "/help", files: [...files, added] })],
    ["raw server ID", () => ({ files: [attachments[0].fileId, added] })],
    ["duplicate retained ID", ([id]) => ({ files: [id, id, added] })],
    ["duplicate selection", (files) => ({ files: [...files, added, added] })],
    ["released selection", (files) => ({ files: [...files, added, released] })],
    ["original after selection", ([id]) => ({ files: [added, id] })]
  ]) {
    const request = await openEdit(chat)
    const reply = await chat.client.queue({ ...request, ...change(request.files) })
    assert.equal(reply.ok, false, reason)
    assert.deepEqual(chat.writes(), [], reason)
  }
})

test("retained files count toward the ten-file limit before upload", posixOnly, async (t) => {
  const chat = await connect(t)
  const request = await openEdit(chat)
  for (let i = 0; i < 9; i++) request.files.push(await stage(chat, i + ".txt"))

  assert.equal((await chat.client.queue(request)).ok, false)
  assert.deepEqual(chat.writes(), [])
})

for (const when of ["before", "during"]) {
  test("a replaced original " + when + " upload prevents a stale PATCH", posixOnly, async (t) => {
    const chat = await connect(t, {
      uploadKind() {
        if (when === "during") replaceOriginal(chat)
        return "file"
      }
    })
    const request = await openEdit(chat)
    request.files.push(await stage(chat, "changes.txt"))
    if (when === "before") replaceOriginal(chat)

    const reply = await chat.client.queue(request)
    assert.deepEqual(reply, { route: "@queue", ok: false, reason: "changed" })
    assert.deepEqual(chat.writes(), when === "before" ? [] : [upload])
    assert.equal(chat.queue[0].attachments[0].fileId, fileIds[0])
  })
}

async function connect(t, { text = caption, uploadKind } = {}) {
  const server = await queuedServer(t, { items: [{ text, attachments }], uploadKind })
  const client = await managedClient(server.home, "interactive")
  t.after(() => client.close())
  const patch = "PATCH /v1/sessions/" + sessionId + "/queue/" + server.queue[0].id
  return { ...server, client, patch }
}

async function openEdit({ client, queue }) {
  const { queue_action: ticket } = await client.open(sessionId)
  assert.match(ticket, /\S/)
  const { id: item, text } = queue[0]
  const target = { session: sessionId, ticket, item }
  const { queue_files: originals, ...reply } = await client.queue({ ...target, action: "open" })
  assert.deepEqual(reply, { route: "@queue", ok: true, ticket, queue_text: text })
  assert.ok(Array.isArray(originals))
  assert.deepEqual(
    originals.map((file) => file.name),
    attachments.map((ref) => ref.name)
  )
  const files = originals.map((file) => file.id)
  assert.equal(new Set(files).size, attachments.length)
  for (const id of files) assert.match(id, /\S/)
  for (const ref of attachments) assert.ok(!JSON.stringify(originals).includes(ref.fileId))
  return { ...target, action: "edit", text, files }
}

async function stage({ root, client }, name) {
  const path = join(root, name)
  await writeFile(path, contents(name))
  const staged = await selection("@stage:" + JSON.stringify({ path, release: "" }), client.files)
  assert.equal(staged.ok, true)
  return staged.asset.id
}

function uploadedReference({ files }, name) {
  const uploaded = files.find(({ record }) => record.name === name)
  assert.ok(uploaded, name)
  const data = contents(name)
  assert.deepEqual(uploaded.data, data)
  return {
    fileId: uploaded.record.id,
    name,
    mimeType: "text/plain",
    sizeBytes: data.length,
    kind: "file"
  }
}

function replaceOriginal({ queue, detail }) {
  queue[0].attachments[0].fileId = fileIds[0]
  detail.promptQueue = structuredClone(queue)
}

test("a hidden file label is rejected before any staged file is uploaded", posixOnly, async (t) => {
  const chat = await connect(t)
  const request = await openEdit(chat)
  const first = await stage(chat, "changes.txt")
  const second = await stage(chat, "&lt;codevisor-hidden.txt")
  const reply = await chat.client.queue({ ...request, files: [first, second] })
  assert.deepEqual(reply, { route: "@queue", ok: false, reason: "rejected" })
  assert.deepEqual(chat.writes(), [])
})
