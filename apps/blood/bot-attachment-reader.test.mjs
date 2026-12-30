import assert from "node:assert/strict"
import { readFile, stat } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import { botSetup } from "./bot-home-fixture.mjs"
import { registerSession } from "./bot-session-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { pictureKey } from "./picture-wire.mjs"
import { attachments } from "./prompt-fixture.mjs"
import { videoResponse } from "./video-wire.mjs"
import { managedClient } from "./worktree.mjs"

const image = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
)
const csv = Buffer.from("Platform,Status\nMac,Ready\n")
const prefix = "/v1/sessions/fern-session"
const platform = { skip: process.platform === "win32" }

async function setup(t, mode, sender) {
  const sample = botSetup()
  const { routes, conversation } = sample
  const { home, pages, requests, root } = await managedServer(t, { routes })
  sample.register(pages)
  pages.delete(prefix + "/conversation")
  routes["GET " + prefix + "/conversation?limit=32"] = () => ({ status: 200, body: conversation })
  await registerSession(sample, pages, root)
  const photo = { ...attachments[0], sizeBytes: image.length }
  const sheet = {
    ...attachments[1],
    name: "Comparison.csv",
    mimeType: "text/csv",
    sizeBytes: csv.length
  }
  const message = conversation.messages[0]
  Object.assign(message, { sender, text: "", attachments: [photo, sheet] })
  const state = { home, requests, conversation, message, photo, sheet, routes }
  for (const [file, bytes] of [
    [photo, image],
    [sheet, csv]
  ]) {
    routes["GET /v1/files/" + file.fileId] = () => {
      state.download?.(file)
      return {
        status: 200,
        bytes,
        headers: { "Content-Type": file.mimeType, "Content-Length": String(bytes.length) }
      }
    }
  }
  routes["GET " + prefix + "/conversation?limit=1&before=2"] = () => ({
    status: 200,
    body: conversation
  })
  const client = await managedClient(home, mode)
  t.after(() => client.close())
  await client.open("@bots")
  const open = () => client.open("bot:fern")
  const page = await open()
  const [picture, document] = page.lines.find((line) => line.message === message.id).files
  const downloads = () => requests.filter((r) => r.startsWith("GET /v1/files/"))
  return Object.assign(state, { client, picture, document, page, downloads, open })
}

async function transfer(client, key, action, path = "") {
  const timeout = AbortSignal.timeout(7000)
  const request = (next, ticket = "") =>
    client.chatFile(
      "@chat-file:" +
        JSON.stringify({ key, action: next, ticket, path: next === action ? path : "" })
    )
  let result = await request(action)
  while (result.waiting) {
    await setImmediate(undefined, { signal: timeout })
    result = await request(result.file_ready ? "commit" : "poll", result.ticket)
  }
  return result
}

for (const [mode, sender] of [
  ["read-only", "bot"],
  ["interactive", "user"]
]) {
  test(
    mode + " bot home renders verified " + sender + " media without exposing storage IDs",
    platform,
    async (t) => {
      const { page, client, photo, sheet, picture, document, open, downloads, requests } =
        await setup(t, mode, sender)
      assert.equal(picture.image, true)
      assert.equal(picture.name, photo.name)
      assert.match(picture.preview, pictureKey)
      assert.equal(document.quick_look, true)
      assert.equal(document.name, sheet.name)
      assert.match(document.transfer, pictureKey)
      assert.notEqual(document.transfer, picture.preview)
      for (const file of [photo, sheet])
        assert.equal(JSON.stringify(page).includes(file.fileId), false)
      assert.deepEqual(downloads(), [])
      assert.deepEqual(await client.original(picture.preview), image)
      assert.equal((await client.thumbnail(picture.preview)).width, 1)
      const current = await open()
      assert.deepEqual(current.lines, page.lines)
      assert.deepEqual(await client.original(picture.preview), image)
      assert.equal(downloads().length, 3)
      await assert.rejects(client.original(photo.fileId))
      await assert.rejects(client.original(document.transfer))
      assert.equal(downloads().length, 3)
      assert.ok(requests.every((request) => request.startsWith("GET ")))
    }
  )

  test(
    mode +
      " bot document supports an explicit separate file, exclusive creation and private preview",
    platform,
    async (t) => {
      const { client, home, document, requests } = await setup(t, mode, sender)
      const target = join(home, document.name)
      const key = document.transfer
      const preview = await transfer(client, key, "preview")
      assert.equal(preview.ok, true)
      assert.deepEqual(await readFile(preview.preview_file), csv)
      const release = await client.chatFile(
        "@chat-file:" + JSON.stringify({ action: "release", key, ticket: preview.ticket, path: "" })
      )
      assert.equal(release.ok, true)
      await assert.rejects(stat(preview.preview_file), { code: "ENOENT" })
      assert.equal((await transfer(client, key, "save", target)).ok, true)
      assert.deepEqual(await readFile(target), csv)
      assert.equal((await stat(target)).mode & 0o777, 0o600)
      assert.equal((await transfer(client, key, "save", target)).ok, false)
      assert.deepEqual(await readFile(target), csv)
      assert.ok(requests.every((request) => request.startsWith("GET ")))
    }
  )
}

test(
  "bot reader rejects a changed reference or owner before file download",
  platform,
  async (t) => {
    const { client, photo, picture, downloads } = await setup(t, "interactive", "user")
    assert.match(picture.preview, pictureKey)
    photo.name = "replacement.png"
    await assert.rejects(client.original(picture.preview))
    assert.deepEqual(downloads(), [])
  }
)

test(
  "reloading the directory revokes the visible bot file even if the bot still exists",
  platform,
  async (t) => {
    const { client, picture, downloads } = await setup(t, "read-only", "bot")
    assert.match(picture.preview, pictureKey)
    await client.open("@bots")
    await assert.rejects(client.original(picture.preview))
    assert.deepEqual(downloads(), [])
  }
)

test(
  "an attachment replaced during a bot image request cannot supply original bytes",
  platform,
  async (t) => {
    const state = await setup(t, "interactive", "bot")
    assert.match(state.picture.preview, pictureKey)
    state.download = () => {
      state.message.sender = "user"
    }
    await assert.rejects(state.client.original(state.picture.preview))
    assert.equal(state.downloads().length, 1)
  }
)

test(
  "a bot document and an original image stay bound to a verified older message",
  platform,
  async (t) => {
    const { open, message, client, conversation, routes, downloads } = await setup(
      t,
      "read-only",
      "bot"
    )
    const old = { messages: [message], working: false, hasMore: false }
    Object.assign(conversation, {
      messages: [
        { ...message, id: "new-message", sequence: 2, attachments: [], text: "New message" }
      ],
      hasMore: true
    })
    for (const query of ["limit=1&before=2", "limit=32&before=2"]) {
      routes["GET " + prefix + "/conversation?" + query] = () => ({ status: 200, body: old })
    }
    const current = await open()
    assert.ok(current.before)
    const previous = await client.open("bot-history:bot:fern:" + current.before)
    assert.equal(previous.lines[0].message, message.id)
    const [picture, document] = previous.lines[0].files
    assert.match(picture.preview, pictureKey)
    assert.match(document.transfer, pictureKey)
    assert.deepEqual(await client.original(picture.preview), image)
    const replacement = structuredClone(message)
    replacement.attachments[1].sizeBytes++
    old.messages[0] = replacement
    assert.equal((await transfer(client, document.transfer, "preview")).ok, false)
    await assert.rejects(client.original(picture.preview))
    assert.equal(downloads().length, 1)
  }
)

async function play(video, key) {
  const timeout = AbortSignal.timeout(7000)
  for (;;) {
    const [header, data] = videoResponse("@media-video:" + key + ":0", video)
    const size = header.readUInt32BE()
    if (size !== 0xffffffff) {
      assert.equal(data?.length ?? 0, size)
      return data
    }
    await setImmediate(undefined, { signal: timeout })
  }
}

test("the bot video reader checks the message again for each playback", platform, async (t) => {
  const { client, open, message, sheet, routes, downloads } = await setup(t, "interactive", "bot")
  const bytes = Buffer.from(
    "000000146674797069736f6d0000000069736f6d0000000c6d64617400ff0a0d",
    "hex"
  )
  const clip = { ...sheet, name: "Dusk.mp4", mimeType: "video/mp4", sizeBytes: bytes.length }
  message.attachments = [clip]
  const url = "GET /v1/files/" + clip.fileId
  routes[url] = () => ({
    status: 200,
    bytes,
    headers: { "Content-Type": clip.mimeType, "Content-Length": String(bytes.length) }
  })
  const page = await open()
  const [file] = page.lines[0].files
  assert.equal(file.video_format, 1)
  assert.equal(file.video_size, bytes.length)
  assert.match(file.preview, pictureKey)
  await assert.rejects(client.original(file.preview))
  await assert.rejects(client.thumbnail(file.preview))
  assert.deepEqual(downloads(), [])
  assert.deepEqual(await play(client.video, file.preview), bytes)
  message.text = "Replaced"
  assert.equal(await play(client.video, file.preview), undefined)
  assert.deepEqual(downloads(), [url])
})
