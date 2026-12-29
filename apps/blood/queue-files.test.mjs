import assert from "node:assert/strict"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"

import { sessionId } from "./delivery-fixture.mjs"
import { attachments } from "./prompt-fixture.mjs"
import { queueCards } from "./queue-files.mjs"
import { queuedServer } from "./queue-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const posixOnly = { skip: process.platform === "win32" }
const queuePath = "/v1/sessions/" + sessionId + "/queue/"
const caption = "Review the notes."
const [, second] = attachments
const first = { ...second, fileId: "11015b53-9368-4496-81c1-5aa0308e2614" }
const originals = [first, second]
const queued = { text: caption, attachments: originals }

test("a file-only change keeps exactly the second same-name original", posixOnly, async (t) => {
  const chat = await connect(t)
  const edit = await openItem(chat)
  const [, keep] = edit.ids

  const patch = await save(t, chat, edit, { text: caption, files: [keep] })
  assert.deepEqual(patch, { text: caption, attachments: [second] })
  assert.deepEqual(chat.queue[0].attachments, [second])
})

test("clearing all files saves the caption and reopens without files", posixOnly, async (t) => {
  const chat = await connect(t)
  const edit = await openItem(chat)
  const text = "Keep just this caption."

  const patch = await save(t, chat, edit, { text, files: [] })
  assert.deepEqual(patch, { text, attachments: [] })
  assert.equal(Object.hasOwn(chat.queue[0], "attachments"), false)
  await openItem(chat)
})

test("a text-only queue item opens with the original reply shape", posixOnly, async (t) => {
  const chat = await connect(t, [caption])
  await openItem(chat)
  assert.deepEqual(chat.writes(), [])
})

test("a new file can replace the entire text of a plain prompt", posixOnly, async (t) => {
  const chat = await connect(t, [caption])
  const edit = await openItem(chat)
  const draft = await stage(chat, "draft.txt", "Review this draft")

  const patch = await save(t, chat, edit, { text: "", files: [draft.id] }, [draft])
  assert.deepEqual(patch, { text: "", attachments: [uploaded(chat, draft)] })
})

for (const mode of ["omitted", "unchanged"]) {
  test("editing the caption preserves both originals with files " + mode, posixOnly, async (t) => {
    const chat = await connect(t)
    const edit = await openItem(chat)
    const change = { text: "Compare the two versions." }
    if (mode === "unchanged") change.files = edit.ids

    await save(t, chat, edit, change)
    assert.deepEqual(chat.queue[0].attachments, originals)
  })
}

test("a retained file precedes new uploads in the requested order", posixOnly, async (t) => {
  const chat = await connect(t)
  const edit = await openItem(chat)
  const alpha = await stage(chat, "alpha.txt", "First draft")
  const beta = await stage(chat, "beta.txt", "Revised draft")
  assert.deepEqual(chat.writes(), [])

  const change = { text: "", files: [edit.ids[1], beta.id, alpha.id] }
  const patch = await save(t, chat, edit, change, [beta, alpha])
  const expected = [second, uploaded(chat, beta), uploaded(chat, alpha)]
  assert.deepEqual(patch, { text: "", attachments: expected })
  assert.deepEqual(chat.queue[0].attachments, expected)
})

test("duplicate retained handles cannot select the same original twice", posixOnly, async (t) => {
  const chat = await connect(t)
  const edit = await openItem(chat)
  const [id] = edit.ids
  await rejectEdit(chat, edit, { text: "Review both.", files: [id, id] })
})

test("duplicate staged IDs are rejected before uploading", posixOnly, async (t) => {
  const chat = await connect(t)
  const edit = await openItem(chat)
  const { id } = await stage(chat, "new.txt", "New notes")
  assert.deepEqual(chat.writes(), [])
  await rejectEdit(chat, edit, { text: "Review both.", files: [edit.ids[0], id, id] })
})

test("a server file ID cannot stand in for its retained handle", posixOnly, async (t) => {
  const chat = await connect(t)
  const edit = await openItem(chat)
  await rejectEdit(chat, edit, { text: "Keep one.", files: [second.fileId] })
})

test("a handle from another item on the same ticket is rejected", posixOnly, async (t) => {
  const chat = await connect(t, [
    { text: caption, attachments: [first] },
    { text: caption, attachments: [second] }
  ])
  const source = await openItem(chat)
  const other = await openItem(chat, 1)
  assert.equal(source.target.ticket, other.target.ticket)
  await rejectEdit(chat, other, { text: "Keep one.", files: source.ids })
})

for (const ticket of ["original", "refreshed"]) {
  const title = "a replaced file's handle is rejected with the " + ticket + " ticket"
  test(title, posixOnly, async (t) => {
    const chat = await connect(t)
    const before = await openItem(chat)
    const replacement = { ...second, fileId: "a38c0964-f422-4796-a04b-215071eae609" }
    await chat.write("PATCH", "/" + before.target.item, {
      text: caption,
      attachments: [first, replacement]
    })

    let edit = before
    if (ticket === "refreshed") {
      edit = await openItem(chat)
      assert.notEqual(edit.target.ticket, before.target.ticket)
      assert.notEqual(edit.ids[1], before.ids[1])
    }
    await rejectEdit(chat, edit, { text: "Keep one.", files: [before.ids[1]] })
    assert.deepEqual(chat.queue[0].attachments, [first, replacement])
  })
}

for (const text of ["", "  \t"]) {
  const title = "removing all files rejects a blank caption " + JSON.stringify(text)
  test(title, posixOnly, async (t) => {
    const chat = await connect(t)
    const edit = await openItem(chat)
    await rejectEdit(chat, edit, { text, files: [] })
  })
}

async function connect(t, items = [queued]) {
  const server = await queuedServer(t, { items })
  const client = await managedClient(server.home, "interactive")
  t.after(() => client.close())
  return { ...server, client }
}

async function openItem({ client, queue }, index = 0) {
  const row = queue[index]
  const page = await client.open(sessionId)
  assert.equal(page.ok, true)
  assert.match(page.queue_action, /^\S+$/)
  const target = { session: sessionId, ticket: page.queue_action, item: row.id }
  const revision = page.queue_edits.find((edit) => edit.id === row.id)
  assert.match(revision.version, /^\S+$/)

  const expected = { route: "@queue", ok: true, ticket: target.ticket, queue_text: row.text }
  const reply = await client.queue({ ...target, action: "open" })
  if (!row.attachments?.length) {
    assert.deepEqual(reply, expected)
    return { target, version: revision.version, ids: [] }
  }

  const { queue_files: files, ...receipt } = reply
  assert.deepEqual(receipt, expected)
  const ids = retainedIds(files, row.attachments)
  return { target, version: revision.version, ids }
}

function retainedIds(files, refs) {
  assert.ok(Array.isArray(files), "Expected queue_files when opening a prompt with attachments")
  assert.deepEqual(
    files.map((file) => file.name),
    refs.map((file) => file.name)
  )
  const wire = JSON.stringify(files)
  for (const ref of refs) assert.equal(wire.includes(ref.fileId), false)

  const ids = files.map((file) => file.id)
  for (const id of ids) assert.match(id, /^\S+$/)
  assert.equal(new Set(ids).size, ids.length)
  return ids
}

async function save(t, chat, { target, version, ids }, change, uploads = []) {
  const route = "PATCH " + queuePath + target.item
  const patch = t.mock.method(chat.routes, route)
  const reply = await chat.client.queue({ ...target, action: "edit", ...change })
  assert.equal(reply.ok, true)
  assert.match(reply.queue_version, /^\S+$/)
  assert.notEqual(reply.queue_version, version)

  const fresh = await chat.client.open(sessionId)
  assert.equal(fresh.ok, true)
  assert.match(fresh.queue_action, /^\S+$/)
  assert.notEqual(fresh.queue_action, target.ticket)
  const revision = fresh.queue_edits.find((edit) => edit.id === target.item)
  assert.deepEqual(reply, {
    route: "@queue",
    ok: true,
    ticket: target.ticket,
    queue_version: revision.version
  })
  const prompt = fresh.prompts.find((row) => row.id === target.item)
  assert.equal(prompt.text, change.text)
  assert.equal(prompt.files, change.files?.length ?? ids.length)

  const writes = chat.writes()
  const posts = uploads.map((file) => "POST /v1/files?name=" + file.name)
  assert.equal(writes.pop(), route)
  assert.deepEqual(writes.toSorted(), posts.toSorted())
  return patch.mock.calls[0].arguments[0]
}

async function rejectEdit(chat, { target }, change) {
  const writes = chat.writes()
  const before = structuredClone(chat.queue)
  const reply = await chat.client.queue({ ...target, action: "edit", ...change })
  assert.equal(reply.route, "@queue")
  assert.equal(reply.ok, false)
  assert.match(reply.reason, /^(rejected|changed)$/)
  assert.deepEqual(chat.writes(), writes)
  assert.deepEqual(chat.queue, before)
}

async function stage({ root, client }, name, text) {
  const path = join(root, name)
  await writeFile(path, text)
  const { id } = await client.files.stage(path)
  return { id, name, text }
}

function uploaded({ files }, { id, name, text }) {
  const { record, data } = files.find((file) => file.record.name === name)
  assert.deepEqual(data, Buffer.from(text))
  assert.notEqual(record.id, id)
  return { fileId: record.id, name, mimeType: "text/plain", sizeBytes: data.length, kind: "file" }
}

const card = (id, name = "notes.txt") => ({ id, name })

test("a queue edit opens only one ordered revision with public filenames", () => {
  const version = "ef35b230-0361-44c8-8eb7-fccff103ff09"
  const other = "6c5508bb-44c6-4b64-b837-c89daff650ce"
  const one = card("kept-" + version + "-0")
  const two = card("kept-" + version + "-1")
  const valid = [one, two]
  assert.deepEqual(queueCards([{ ...one, fileId: "private" }, two]), valid)
  for (const files of [
    [one, card("kept-" + other + "-1")],
    [two, one],
    [card("kept--0")],
    [card(one.id, "../sample")],
    [card(one.id, "file\\name")],
    [card(one.id, "&lt;codevisor-hidden")],
    [card(one.id, null)],
    [null],
    []
  ]) {
    assert.throws(() => queueCards(files))
  }
})
