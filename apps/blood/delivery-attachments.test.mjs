import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { chat, select, sessionId } from "./delivery-fixture.mjs"
import { Delivery } from "./delivery.mjs"
import { attachments, duringUpload, fileIds, stagedFiles } from "./prompt-fixture.mjs"

const text = "  Review these files.\n\tKeep λ.  "

test("a file-only follow-up uploads once in the selected order", async (t) => {
  const f = fixture(t)
  const send = () => f.submit({ text: "" })
  const result = await duringUpload(f.files, send, async () => {
    assert.equal(await send(), "pending")
    assert.equal(f.offer(), undefined)
    assert.equal(f.posts.length, 0)
  })
  assert.equal(result, "accepted")
  assert.equal(await f.submit({ text: "", retry: true }), "accepted")
  assert.deepEqual(f.events, ["check", "upload", "check", "post"])
  assert.deepEqual(f.files.uploads, [fileIds])
  const { clientActionId, ...body } = f.posts[0]
  assert.deepEqual(body, { text: "", attachments, delivery: "queue", messageId: f.ticket })
  assert.match(clientActionId, /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/)
  assert.notEqual(clientActionId, f.ticket)

  const item = { ...userEcho(f), text: "" }
  f.detail.items.push(item)
  f.detail.conversation.push(structuredClone(item))
  assert.equal(await f.delivery.reconcile(f.expected, f.detail), f.ticket)
})

test("invalid IDs, supplied references and unsafe text skip transport", async (t) => {
  const f = fixture(t)
  f.files.valid = () => true
  const eleven = Array.from({ length: 11 }, (_, i) => fileIds[0].slice(0, -2) + String(i + 10))
  for (const files of [
    null,
    fileIds[0],
    [null],
    [fileIds[0], fileIds[0]],
    [fileIds[0].toUpperCase()],
    ["../file"],
    attachments,
    eleven
  ])
    assert.equal(await f.submit({ files }), "blocked", JSON.stringify(files))
  for (const input of [
    undefined,
    " \t\n",
    " \n/help now",
    "<codevisor-quote>",
    "</CODEVISOR-event>",
    "a\0b",
    "\ud800",
    "é".repeat(12_000) + "a"
  ])
    assert.equal(await f.submit({ text: input }), "blocked", JSON.stringify(input))
  assert.equal(await f.submit({ attachments }), "blocked")
  assert.equal(await f.submit({ text: "", files: [] }), "blocked")
  assert.deepEqual(f.events, [])

  const ten = eleven.slice(0, 10)
  const refs = ten.map((_, i) => ({
    ...attachments[0],
    fileId: attachments[0].fileId.slice(0, -1) + i
  }))
  f.files.upload = async () => Object.freeze(refs)
  assert.equal(await f.submit({ files: ten, text: "é".repeat(12_000) }), "accepted")
  assert.deepEqual(f.posts[0].attachments, refs)
})

test("an unavailable file or changed destination blocks before upload", async (t) => {
  const f = fixture(t)
  assert.equal(await f.submit({ files: [fileIds[0], attachments[1].fileId] }), "blocked")
  assert.deepEqual(f.events, [])
  select(f, "model", "gpt-5.3-codex")
  assert.equal(await f.submit(), "blocked")
  assert.deepEqual(f.events, ["check"])
})

test("a failed or partial upload leaves the ticket unused", async (t) => {
  const f = fixture(t)
  const upload = f.files.upload.bind(f.files)
  f.files.upload = async () => {
    throw new Error("interrupted")
  }
  assert.equal(await f.submit(), "blocked")
  f.files.upload = async () => [attachments[0]]
  assert.equal(await f.submit(), "blocked")
  assert.equal(await f.submit({ retry: true }), "blocked")
  assert.deepEqual(f.posts, [])

  f.files.upload = upload
  assert.equal(await f.submit(), "accepted")
  assert.equal(f.posts.length, 1)
  assert.equal(f.posts[0].messageId, f.ticket)
})

for (const [change, interrupt] of [
  ["checkout replacement", replaceCheckout],
  ["a new model", (f) => select(f, "model", "gpt-5.3-codex")],
  ["a new queued message", (f) => f.queue.push({ id: "other", sessionId, text })],
  [
    "a staged file removal",
    (f) => {
      f.files.valid = () => false
    }
  ]
]) {
  test(change + " during upload prevents the prompt", async (t) => {
    const f = fixture(t)
    const upload = f.files.upload.bind(f.files)
    f.files.upload = async (ids) => {
      const uploaded = await upload(ids)
      interrupt(f)
      return uploaded
    }
    assert.equal(await f.submit(), "blocked")
    assert.deepEqual(f.events, ["check", "upload", "check"])
    assert.deepEqual(f.posts, [])
  })
}

test("an ambiguous receipt binds retry to the exact text and ordered files", async (t) => {
  const f = fixture(t)
  const ids = [...fileIds]
  f.receipt.attachments = attachments.toReversed()
  assert.equal(await f.submit({ files: ids }), "unknown")
  ids.splice(0, fileIds.length, ...fileIds.toReversed())
  delete f.receipt.attachments
  assert.equal(await f.submit(), "unknown")
  for (const files of [undefined, [fileIds[0]], ids, [...fileIds, sessionId]])
    assert.equal(await f.submit({ retry: true, files }), "blocked")
  assert.equal(await f.submit({ retry: true, text: text.trim() }), "blocked")
  assert.equal(await f.submit({ retry: true, attachments }), "blocked")
  assert.deepEqual(f.events, ["check", "upload", "check", "post"])

  f.files.valid = () => false
  assert.equal(await f.submit({ retry: true }), "accepted")
  assert.equal(await f.submit({ retry: true, files: ids }), "blocked")
  assert.deepEqual(f.files.uploads, [fileIds])
  assert.equal(f.posts[0].text, text)
  assert.deepEqual(f.posts[0].attachments, attachments)
  assert.deepEqual(f.posts[1], f.posts[0])
  assert.equal(f.posts.length, 2)
})

test("queue recovery requires one ordinary user prompt with every reference", async (t) => {
  const f = fixture(t)
  await missReceipt(f)
  const row = { id: f.ticket, sessionId, text, attachments }
  const retry = () => f.submit({ retry: true })
  for (const change of [
    { messageId: sessionId },
    { clientActionId: sessionId },
    { attachments: undefined },
    { attachments: attachments.toReversed() },
    { attachments: [{ ...attachments[0], kind: "file" }, attachments[1]] },
    { origin: "system" },
    { attribution: { source: "agent" } },
    { sentByAgentId: "other" },
    { sentByAgentMachineId: "other" }
  ]) {
    f.queue[0] = { ...row, ...change }
    assert.equal(await retry(), "unknown")
  }

  f.queue[0] = row
  f.queue.push({ ...row, sessionId: "other" })
  assert.equal(await retry(), "unknown")
  f.queue.pop()
  f.detail.promptQueue = [{ ...row, attachments: [] }]
  assert.equal(await retry(), "unknown")
  f.detail.promptQueue = [row, row]
  assert.equal(await retry(), "unknown")
  f.detail.promptQueue = [structuredClone(row)]
  assert.equal(await retry(), "accepted")
  assert.equal(f.posts.length, 1)
  assert.deepEqual(f.files.uploads, [fileIds])
})

test("a matching row cannot override a conflicting transcript or queue echo", async (t) => {
  const f = fixture(t)
  await missReceipt(f)
  const item = userEcho(f)
  f.detail.items.push(item)
  f.queue.push({ id: f.ticket, sessionId, text, attachments })
  assert.equal(await f.submit({ retry: true }), "unknown")
  f.queue.pop()
  f.detail.items.push({ ...item, origin: "fork", sequence: 4 })
  assert.equal(await f.submit({ retry: true }), "unknown")
  f.detail.items.pop()
  for (const change of [{ attachments: [] }, { messageId: "other" }, { sessionId: "other" }]) {
    f.detail.conversation.push({ ...item, ...change })
    assert.equal(await f.submit({ retry: true }), "unknown")
    f.detail.conversation.pop()
  }
  f.detail.conversation.push(structuredClone(item))
  assert.equal(await f.submit({ retry: true }), "accepted")
  assert.equal(f.posts.length, 1)
})

test("only a complete matching transcript echo unlocks the next offer", async (t) => {
  const f = fixture(t)
  await missReceipt(f)
  const item = userEcho(f)
  const answer = { ...f.detail.items.at(-1), id: "reply", sequence: 4 }
  f.detail.items.push(item, answer)
  f.detail.conversation.push(structuredClone(item), answer)
  f.detail.nextBefore = "10"
  const older = () => ({ eventCursor: 12, items: [userEcho(f)] })

  for (const refs of [undefined, [], attachments.slice(1), attachments.toReversed()]) {
    item.attachments = refs
    assert.equal(await f.delivery.reconcile(f.expected, f.detail, older), undefined)
    assert.equal(f.offer(), undefined)
  }
  item.attachments = attachments
  const next = f.offer()
  assert.ok(next)
  assert.notEqual(next, f.ticket)
})

test("an older page needs a unique match with all attachment fields in order", async (t) => {
  const f = fixture(t)
  await missReceipt(f)
  const item = userEcho(f)
  const page = { ...f.detail, nextBefore: "10" }
  const reconcile = (items) =>
    f.delivery.reconcile(f.expected, page, () => ({ eventCursor: 12, items }))
  for (const change of [
    { name: "renamed.png" },
    { fileId: fileIds[0] },
    { mimeType: "image/jpeg" },
    { sizeBytes: 1 },
    { kind: "file" }
  ]) {
    const changed = [{ ...attachments[0], ...change }, attachments[1]]
    assert.equal(await reconcile([{ ...item, attachments: changed }]), undefined)
  }
  assert.equal(await reconcile([{ ...item, attachments: attachments.toReversed() }]), undefined)
  assert.equal(await reconcile([{ ...item, sequence: 2 }, item]), undefined)
  assert.equal(await reconcile([item, { ...item, sequence: 4 }]), undefined)
  const conflicting = (before) => {
    if (before === 10) {
      const mismatch = { ...item, sequence: 6, attachments: [] }
      return { eventCursor: 12, nextBefore: "6", items: [mismatch] }
    }
    return { eventCursor: 13, items: [item] }
  }
  assert.equal(await f.delivery.reconcile(f.expected, page, conflicting), undefined)
  assert.equal(await reconcile([item]), f.ticket)
  assert.equal(await f.submit({ retry: true }), "blocked")
  assert.equal(f.posts.length, 1)
})

function fixture(t) {
  const folder = realpathSync.native(mkdtempSync(join(tmpdir(), "blood-attachments-")))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const root = join(folder, "checkout")
  mkdirSync(root)
  const { expected, navigation, detail } = chat(root)
  const files = stagedFiles()
  const events = []
  const queue = []
  const posts = []
  const receipt = { accepted: true, delivered: "queued" }
  const upload = files.upload.bind(files)
  files.upload = (ids) => {
    events.push("upload")
    return upload(ids)
  }
  const delivery = new Delivery({
    files,
    check() {
      events.push("check")
      return structuredClone({ navigation, page: detail, queue })
    },
    post(session, body) {
      events.push("post")
      posts.push(structuredClone(body))
      return { sessionId: session, ...receipt }
    }
  })
  const offer = () => delivery.offer(expected, navigation, detail)
  const ticket = offer()
  assert.ok(ticket)
  receipt.queueItemId = ticket
  const request = { session: sessionId, ticket, files: fileIds, text, retry: false }
  const submit = (fields) => delivery.submit({ ...request, ...fields })
  return {
    expected,
    navigation,
    detail,
    queue,
    files,
    events,
    posts,
    receipt,
    delivery,
    offer,
    ticket,
    submit
  }
}

function replaceCheckout({ expected }) {
  renameSync(expected.root, expected.root + "-original")
  mkdirSync(expected.root)
}

async function missReceipt(f) {
  delete f.receipt.queueItemId
  assert.equal(await f.submit(), "unknown")
  f.receipt.queueItemId = f.ticket
  assert.equal(f.posts.length, 1)
}

function userEcho(f) {
  return { ...f.detail.items[0], id: "prompt", messageId: f.ticket, sequence: 3, text, attachments }
}

test("a confirmed change to a queued attachment leaves the original unconfirmed but unlocks the next message", async (t) => {
  const f = fixture(t)
  await missReceipt(f)
  const item = { ...userEcho(f), attachments: attachments.slice(1) }
  const answer = { ...f.detail.items.at(-1), id: "reply", sequence: 4 }
  f.detail.items.push(item, answer)
  f.detail.conversation.push(structuredClone(item), answer)
  assert.equal(await f.delivery.reconcile(f.expected, f.detail), undefined)
  assert.equal(f.delivery.edited(f.expected), f.ticket)
  assert.equal(await f.submit({ retry: true }), "blocked")
  const next = f.offer()
  assert.ok(next)
  assert.notEqual(next, f.ticket)
  assert.equal(f.posts.length, 1)
})

test("disagreeing transcript copies never dismiss a pending send as a remote edit", async (t) => {
  const f = fixture(t)
  await missReceipt(f)
  const item = userEcho(f)
  f.detail.items.push(item)
  f.detail.conversation.push(structuredClone(item))
  item.attachments = attachments.slice(1)
  assert.equal(await f.delivery.reconcile(f.expected, f.detail), undefined)
  assert.equal(f.delivery.edited(f.expected), undefined)
  assert.equal(f.offer(), undefined)
  assert.equal(f.posts.length, 1)
})
