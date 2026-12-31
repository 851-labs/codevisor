import assert from "node:assert/strict"
import { hash, randomUUID } from "node:crypto"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { relayLibraries } from "./mac/relay-fixture.mjs"
import { opening, submission } from "./reader.mjs"
import { remoteFixture } from "./remote-chat-fixture.mjs"
import { remoteRoute, remoteUploadLimit } from "./remote-routes.mjs"
import { Selections } from "./staging.mjs"

const lib = await relayLibraries()
const mac = { skip: process.platform === "win32", timeout: 60000 }
const pick = { project: "project", harness: "codex", model: "large" }

function collect(target) {
  return async ({ name, mimeType }, chunks) => {
    const bytes = []
    for await (const chunk of chunks) bytes.push(chunk)
    const body = Buffer.concat(bytes)
    const receipt = {
      id: randomUUID(),
      kind: "file",
      createdAt: new Date(0).toISOString(),
      name,
      mimeType,
      sizeBytes: body.length,
      sha256: hash("sha256", body)
    }
    target.push(receipt)
    return receipt
  }
}

async function selection(t, bytes, name = "drawing.txt") {
  const folder = await mkdtemp(join(tmpdir(), "blood-files-"))
  const local = []
  const files = new Selections({ send: collect(local), sizes: true })
  t.after(async () => {
    await files.close()
    await rm(folder, { recursive: true, force: true })
  })
  const path = join(folder, name)
  await writeFile(path, bytes)
  const item = await files.stage(path)
  assert.equal(item.size_bytes, Buffer.byteLength(bytes))
  await writeFile(path, "Later version")
  return { local, files, ids: [item.id] }
}

async function office(t, options, bytes, name) {
  const staged = await selection(t, bytes, name)
  const f = await remoteFixture(lib, {
    assets: { files: staged.files },
    echo: true,
    git: true,
    ...options
  })
  t.after(() => f.pair.controller.abort())
  const room = await f.connect()
  const route = "@parameters:" + JSON.stringify(pick)
  await room.open("@models-refresh")
  for (const step of ["@models", route]) {
    for (let i = 0; i <= 100; i++) {
      const reply = await room.open(step)
      assert.equal(reply.ok, true)
      if (!reply.waiting) break
      await setImmediate()
      assert.ok(i < 100)
    }
  }
  const fields = {
    ...pick,
    effort: "high",
    text: "Review the sketch.",
    ticket: room.snapshot().launch,
    retry: false,
    files: staged.ids
  }
  const start = () => opening("@launch:" + JSON.stringify(fields), room.callbacks.start)
  return { ...f, ...staged, room, fields, start }
}

test(
  "the same staged selection keeps independent receipts for local and each remote account",
  mac,
  async (t) => {
    const { local, files, ids } = await selection(t, "First")
    const a = [],
      b = []
    const first = files.destination(collect(a), 10),
      second = files.destination(collect(b), 10)
    const [x, y, z, z2] = await Promise.all([
      files.upload(ids),
      first.upload(ids),
      second.upload(ids),
      second.upload(ids)
    ])
    assert.equal(local.length, 1)
    assert.equal(a.length, 1)
    assert.equal(b.length, 1)
    assert.deepEqual(z, z2)
    assert.equal(new Set([x[0].fileId, y[0].fileId, z[0].fileId]).size, 3)
    first.forgetUpload(ids[0], z[0].fileId)
    assert.deepEqual(await first.upload(ids), y)
    first.forgetUpload(ids[0], y[0].fileId)
    assert.notDeepEqual(await first.upload(ids), y)
    assert.deepEqual(await second.upload(ids), z)
    assert.deepEqual(await files.upload(ids), x)
    assert.deepEqual([local.length, a.length, b.length], [1, 2, 1])
    await files.release(ids[0])
    await assert.rejects(first.upload(ids))
    assert.equal(second.valid(ids), false)
  }
)

test(
  "a remote workspace uploads staged bytes in separate frames before its opening prompt",
  mac,
  async (t) => {
    const bytes = Buffer.alloc(512 * 1024 + 4097, 37)
    const name = "舟 + 🌱 & draft.txt"
    const { start, uploads, data, pair, room, files, ids, local } = await office(t, {}, bytes, name)
    const localReceipt = await files.upload(ids)
    const result = await start()
    assert.deepEqual(pair.errors, [])
    assert.equal(result.delivery, "accepted")
    assert.deepEqual(await start(), result)
    assert.equal(uploads.length, 1)
    assert.deepEqual(uploads[0].body, bytes)
    const reference = data.log[1].body.attachments[0]
    assert.equal(reference.name, name)
    assert.equal(reference.sizeBytes, bytes.length)
    assert.equal(reference.fileId, uploads[0].value.id)
    assert.notEqual(reference.fileId, localReceipt[0].fileId)
    assert.equal(room.snapshot().upload_limit, remoteUploadLimit)
    const read = await room.open(result.workspace.home.id)
    const answer = await submission(
      "@send:" +
        JSON.stringify({
          session: read.route,
          ticket: read.ticket,
          files: ids,
          retry: false,
          text: "Compare this version."
        }),
      room.callbacks.submit
    )
    assert.equal(answer.delivery, "accepted")
    assert.deepEqual(data.log[2].body.attachments, [reference])
    assert.equal(uploads.length, 1)
    assert.equal(local.length, 1)
    assert.equal(pair.requests.filter((row) => row.path.startsWith("/v1/files?")).length, 1)
  }
)

test(
  "an oversized selection fails before scratch, workspace, upload or prompt creation",
  mac,
  async (t) => {
    const { fields, room, start, data, local, uploads } = await office(
      t,
      { maxUploadBytes: 4 },
      "12345"
    )
    assert.equal(room.snapshot().upload_limit, 4)
    fields.project = "project"
    const result = await start()
    assert.notEqual(result.delivery, "accepted")
    assert.deepEqual(data.log, [])
    assert.deepEqual(local, [])
    assert.deepEqual(uploads, [])
  }
)

test("a changed account between upload and confirmation blocks the prompt", mac, async (t) => {
  const f = await office(
    t,
    {
      beforeReply(e) {
        if (e.route.startsWith("files?")) f.account.userId = "different"
      }
    },
    "12345"
  )
  assert.notEqual((await f.start()).delivery, "accepted")
  assert.equal(f.uploads.length, 1)
  assert.ok(f.data.log.every((row) => !row.route.endsWith("/prompt")))
  assert.deepEqual(f.local, [])
})

test(
  "a mismatched hash never becomes an attachment receipt or reaches a prompt",
  mac,
  async (t) => {
    const f = await office(
      t,
      {
        beforeReply(e) {
          if (e.route.startsWith("files?")) e.value.sha256 = "5".repeat(64)
        }
      },
      "12345"
    )
    const result = await f.start()
    assert.notEqual(result.delivery, "accepted")
    assert.equal(f.uploads.length, 1)
    assert.ok(f.data.log.every((row) => !row.route.endsWith("/prompt")))
  }
)

test("machine uploads accept a single canonical encoded name only", () => {
  assert.ok(remoteRoute("files?name=bird%20%26%20butterfly.png", "POST"))
  for (const value of [
    "",
    "%2E%2E",
    "bad%",
    "a/b",
    "a%2Fb",
    "a&name=b",
    "a%0Ab",
    "%61",
    "%EF%BF%BD".repeat(100)
  ]) {
    assert.equal(remoteRoute("files?name=" + value, "POST"), false)
  }
  assert.equal(remoteRoute("files?name=example.txt", "GET"), false)
})
