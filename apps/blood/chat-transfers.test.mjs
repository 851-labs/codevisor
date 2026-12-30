import assert from "node:assert/strict"
import { chmod, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { PassThrough } from "node:stream"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { chatTransfers } from "./chat-transfers.mjs"
import { messageId, mirrorTranscript, sessionId } from "./delivery-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { pictureKey } from "./picture-wire.mjs"
import { attachments } from "./prompt-fixture.mjs"
import { readerSession } from "./reader-session.mjs"
import { serveReader } from "./reader.mjs"
import { managedClient } from "./worktree.mjs"

const bytes = Buffer.from("Surface,Color\nSea,Cove\n")
const sheet = { ...attachments[1], name: "Map.csv", mimeType: "text/csv", sizeBytes: bytes.length }
const id = sheet.fileId
const path = "/v1/files/" + id
const route = "@chat-file"
const rejected = { route, ok: false }
const supported = { skip: process.platform === "win32" }

function request(key, action, ticket = "", file = "") {
  return route + ":" + JSON.stringify({ key, action, ticket, path: file })
}

async function setup(t, mode, role = "assistant", file = sheet, update) {
  const routes = {}
  const { home, detail, requests } = await managedServer(t, { routes })
  const item = detail.items.find((i) => i.role === role)
  Object.assign(item, { id: messageId, attachments: [{ ...file }], text: "Here’s the palette." })
  mirrorTranscript(detail)
  const calls = () => requests.filter((r) => r.includes("/files/"))
  routes["GET " + path] = () => {
    update?.(detail, item)
    return {
      status: 200,
      bytes,
      headers: { "Content-Length": String(bytes.length), "Content-Type": file.mimeType }
    }
  }
  const client = await managedClient(home, mode)
  t.after(() => client.close())
  const page = await client.open(sessionId)
  const chip = page.lines.find((i) => i.message === item.id)?.files?.[0]
  return { client, home, detail, item, requests, calls, chip, key: chip?.transfer }
}

async function receive(client, response) {
  const timeout = AbortSignal.timeout(7000)
  assert.equal(response.route, route)
  assert.equal(response.ok, true)
  assert.match(response.ticket, pictureKey)
  while (response.waiting) {
    await setImmediate(undefined, { signal: timeout })
    response = await client.chatFile(
      request(response.key, response.file_ready ? "commit" : "poll", response.ticket)
    )
  }
  return response
}

for (const [mode, role] of [
  ["interactive", "assistant"],
  ["read-only", "user"]
]) {
  test(
    mode + " opens a private preview of a verified " + role + " document and removes it on release",
    supported,
    async (t) => {
      const { client, requests, calls, chip, key } = await setup(t, mode, role)
      assert.match(key, pictureKey)
      assert.notEqual(key, id)
      assert.deepEqual(chip, {
        id,
        name: sheet.name,
        image: false,
        transfer: key,
        quick_look: true
      })
      assert.deepEqual(calls(), [])
      const pending = await client.chatFile(request(key, "preview"))
      assert.equal(pending.waiting, true)
      assert.equal(pending.key, key)
      assert.equal(pending.preview_file, undefined)
      for (const line of [
        request(key, "preview"),
        request(key, "release", id),
        request(id, "poll", pending.ticket)
      ])
        assert.deepEqual(await client.chatFile(line), rejected)
      const reply = await receive(client, pending)
      assert.equal(reply.ok, true)
      assert.equal(reply.ticket, pending.ticket)
      assert.equal(basename(reply.preview_file), sheet.name)
      assert.deepEqual(await readFile(reply.preview_file), bytes)
      assert.equal((await stat(reply.preview_file)).mode & 0o777, 0o600)
      assert.equal((await stat(dirname(reply.preview_file))).mode & 0o777, 0o700)
      assert.deepEqual(await client.chatFile(request(key, "poll", reply.ticket)), rejected)
      assert.equal((await client.chatFile(request(key, "release", reply.ticket))).ok, true)
      await assert.rejects(stat(dirname(reply.preview_file)), { code: "ENOENT" })
      assert.deepEqual(calls(), ["GET " + path])
      assert.ok(requests.every((r) => r.startsWith("GET ")))
    }
  )

  test(
    mode + " Save As only writes to a fresh file chosen for this attachment",
    supported,
    async (t) => {
      const { client, requests, home, key, calls } = await setup(t, mode, role)
      const target = join(home, "Palette.csv")
      const old = join(home, "Old.csv")
      await writeFile(old, "Keep")
      for (const destination of [old, join(home, "Renamed.app"), join(home, ".Hidden.csv")]) {
        assert.deepEqual(
          await receive(client, await client.chatFile(request(key, "save", "", destination))),
          rejected
        )
      }
      assert.deepEqual(calls(), [])
      const result = await receive(client, await client.chatFile(request(key, "save", "", target)))
      assert.equal(result.ok, true)
      assert.equal(result.preview_file, undefined)
      assert.deepEqual(await readFile(target), bytes)
      assert.equal(await readFile(old, "utf8"), "Keep")
      assert.ok(requests.every((r) => r.startsWith("GET ")))
      assert.deepEqual(calls(), ["GET " + path])
      assert.deepEqual(await client.chatFile(request(key, "release", result.ticket)), rejected)
      await client.close()
      assert.deepEqual(await readFile(target), bytes)
    }
  )
}

test(
  "closing a session retires the Quick Look file and stops new attachments",
  supported,
  async (t) => {
    const { client, key } = await setup(t, "read-only")
    const { preview_file } = await receive(client, await client.chatFile(request(key, "preview")))
    assert.deepEqual(await readFile(preview_file), bytes)
    await client.close()
    await assert.rejects(stat(preview_file), { code: "ENOENT" })
    assert.deepEqual(await client.chatFile(request(key, "preview")), rejected)
  }
)

test(
  "renaming a document while downloading it leaves no destination or partial file",
  supported,
  async (t) => {
    const { home, key, client, calls } = await setup(
      t,
      "interactive",
      "assistant",
      sheet,
      (detail, item) => {
        item.attachments[0].name = "Changed.csv"
        mirrorTranscript(detail)
      }
    )
    const before = (await readdir(home)).toSorted()
    const done = await receive(
      client,
      await client.chatFile(request(key, "save", "", join(home, "New.csv")))
    )
    assert.deepEqual(done, rejected)
    assert.deepEqual(calls(), ["GET " + path])
    assert.deepEqual((await readdir(home)).toSorted(), before)
  }
)

test(
  "no preview is issued for an archive and no file is fetched for an invalid action",
  supported,
  async (t) => {
    const zip = { ...sheet, name: "Archive.zip", mimeType: "application/zip" }
    const { client, calls, chip, key } = await setup(t, "interactive", "user", zip)
    assert.match(key, pictureKey)
    assert.equal(chip.quick_look, undefined)
    const normal = request(key, "save", "", "/tmp/save.zip")
    for (const line of [
      request(id, "preview"),
      request(key, "preview"),
      request(id, "save", "", "/tmp/file.zip"),
      request(key, "share"),
      request(key, "save"),
      request(key, "release"),
      request(key, "poll"),
      request(key, "preview", "", "/tmp/external"),
      request(key, "save", key, "/tmp/file.zip"),
      "@chat-file:{",
      normal.replace("{", '{"action":"preview",'),
      normal.replace("{", '{"extra":"",'),
      normal.padEnd(66000)
    ])
      assert.deepEqual(await client.chatFile(line), rejected)
    assert.deepEqual(calls(), [])
  }
)

test(
  "a now private document cannot load through an earlier public handle",
  supported,
  async (t) => {
    const { client, key, calls, item } = await setup(t, "read-only", "user")
    item.hidden = true
    assert.deepEqual(
      await receive(client, await client.chatFile(request(key, "preview"))),
      rejected
    )
    assert.deepEqual(calls(), [])
  }
)

async function exchange(input, line) {
  const incoming = new PassThrough()
  const outgoing = new PassThrough()
  let text = ""
  outgoing.setEncoding("utf8")
  outgoing.on("data", (chunk) => {
    text += chunk
  })
  const reader = serveReader("{}", input.open, input.callbacks, incoming, outgoing)
  incoming.end(line + "\n")
  await reader
  return text
    .trim()
    .split("\n")
    .map((value) => JSON.parse(value))
}

test(
  "the private read-only reader can export an issued document and rejects a guessed key",
  supported,
  async (t) => {
    const { client, key, calls, home } = await setup(t, "read-only")
    const input = readerSession(client, {
      profiles: client.profiles,
      palette: { files: [], decorate() {} },
      interactive: true
    })
    const file = join(home, "Private.csv")
    const wrong = await exchange(input, request(id, "save", "", file))
    assert.deepEqual(wrong, [{}, rejected])
    assert.deepEqual(calls(), [])
    const [initial, reply] = await exchange(input, request(key, "save", "", file))
    assert.deepEqual(initial, {})
    assert.equal(reply.waiting, true)
    assert.equal(reply.key, key)
    assert.equal(JSON.stringify(reply).includes(home), false)
    assert.equal((await receive(client, reply)).ok, true)
    assert.deepEqual(await readFile(file), bytes)
    assert.deepEqual(calls(), ["GET " + path])
  }
)

test("offline snapshots do not expose a transfer callback", async () => {
  let requested = false
  const input = {
    callbacks: {
      offline: true,
      chatFile() {
        requested = true
        return rejected
      }
    }
  }
  assert.deepEqual(await exchange(input, request(id, "preview")), [{}])
  assert.equal(requested, false)
})

test(
  "release interrupts a stalled document download without publishing a partial file",
  supported,
  async (t) => {
    const { home } = await managedServer(t)
    const outPath = join(home, "Cancelled.csv")
    const before = await readdir(home)
    const started = Promise.withResolvers()
    const blocked = Promise.withResolvers()
    const pictures = { document: () => ({ file: sheet, verify: () => true, type: "preview" }) }
    const downloads = chatTransfers(
      pictures,
      (_id, _thumbnail, signal) => {
        started.resolve(signal)
        return blocked.promise
      },
      new AbortController().signal
    )
    t.after(() => downloads.close())
    const first = await downloads.request(request(id, "save", "", outPath))
    assert.equal(first.waiting, true)
    const signal = await started.promise
    const second = await downloads.request(request(id, "preview"))
    assert.deepEqual(second, rejected)
    const reply = await downloads.request(request(id, "release", first.ticket))
    assert.equal(reply.ok, true)
    assert.equal(signal.aborted, true)
    blocked.resolve(new Response(bytes))
    assert.deepEqual(await downloads.request(request(id, "poll", first.ticket)), rejected)
    assert.deepEqual(await readdir(home), before)
  }
)

test(
  "a complete download remains private until commit and can still be cancelled",
  supported,
  async (t) => {
    const { home, client, key, calls } = await setup(t, "read-only")
    const target = join(home, "Stopped.csv")
    const before = await readdir(home)
    let response = await client.chatFile(request(key, "save", "", target))
    const timeout = AbortSignal.timeout(5000)
    while (response.waiting && !response.file_ready) {
      await setImmediate(undefined, { signal: timeout })
      response = await client.chatFile(request(key, "poll", response.ticket))
    }
    assert.equal(response.file_ready, true)
    assert.deepEqual(calls(), ["GET " + path])
    assert.equal((await readdir(home)).includes("Stopped.csv"), false)
    const wrong = await client.chatFile(request(key, "commit", id))
    assert.deepEqual(wrong, rejected)
    assert.equal((await client.chatFile(request(key, "release", response.ticket))).ok, true)
    assert.deepEqual(await client.chatFile(request(key, "commit", response.ticket)), rejected)
    assert.deepEqual(await readdir(home), before)
  }
)

test(
  "a shared writable folder rejects a copy before any file bytes are requested",
  supported,
  async (t) => {
    const { home, client, key, calls } = await setup(t, "interactive")
    const folder = join(home, "Exports")
    await mkdir(folder)
    await chmod(folder, 0o770)
    assert.deepEqual(
      await receive(
        client,
        await client.chatFile(request(key, "save", "", join(folder, "New.csv")))
      ),
      rejected
    )
    assert.deepEqual(calls(), [])
    assert.deepEqual(await readdir(folder), [])
  }
)
