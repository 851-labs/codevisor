import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { readFile, unlink, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { crc32, deflateSync } from "node:zlib"

import { mirrorTranscript, sessionId } from "../delivery-fixture.mjs"
import { documentServer } from "../save-document-fixture.mjs"
import { exerciseImport, importWrites } from "./exercise-import.mjs"
import { exerciseMarkup } from "./exercise-markup.mjs"
import { exerciseSettings } from "./exercise-settings.mjs"
import { terminalProbe } from "./exercise-terminal.mjs"

const text = "Check the color palette."
const name = "Color palette.png"
const mimeType = "image/png"
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/
const width = 2
const height = 1
const pixels = Buffer.from([255, 10, 0, 255, 0, 0, 255, 255])
const navigationLimit = 1048576 + 10 * 478000
const replyLimit = 2 ** 20

export async function exerciseHelper(path) {
  const after = []
  const errors = []
  try {
    const routes = {}
    const uploadKind = (filename, mime) =>
      filename === name && mime === mimeType ? "image" : "file"
    const server = await documentServer(
      { after: (fn) => after.push(fn) },
      { routes, uploadKind, content: "\uFEFFNotes\r\n" }
    )
    const { home, root, requests } = server
    const env = { HOME: home, PATH: "/usr/bin:/bin", TMPDIR: home }
    const helper = resolve(path)
    checkSmoke(helper, env, requests)

    const photo = await createPhoto(root)
    const fixture = { ...server, routes, photo, terminal: terminalProbe(server, routes, after) }
    await run(helper, env, "read-only", fixture)
    checkNoWrites(fixture)
    await run(helper, env, "interactive", fixture)
    checkRequests(fixture)
  } catch (error) {
    errors.push(error)
  } finally {
    for (const cleanup of after.toReversed()) {
      try {
        await cleanup()
      } catch (error) {
        errors.push(error)
      }
    }
  }
  if (errors.length === 1) throw errors[0]
  if (errors.length) throw new AggregateError(errors, "Blood helper exercise failed")
}

function checkSmoke(path, env, requests) {
  const options = { cwd: env.HOME, env, timeout: 10000, killSignal: "SIGKILL" }
  const probe = spawnSync(path, ["--sanity"], options)
  if (probe.error) throw probe.error
  assert.equal(probe.status, 0)
  assert.equal(probe.stdout.length, 0)
  assert.equal(requests.length, 0)

  const rejected = spawnSync(path, ["--eval", "1"], options)
  if (rejected.error) throw rejected.error
  assert.equal(rejected.status, 2)
  assert.equal(rejected.stdout.length, 0)
  assert.equal(requests.length, 0)
}

async function createPhoto(root) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header.set([8, 6], 8)
  const row = Buffer.concat([Buffer.from([0]), pixels])
  const bytes = Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    pngChunk("IHDR", header),
    pngChunk("sRGB", Buffer.from([0])),
    pngChunk("IDAT", deflateSync(row)),
    pngChunk("IEND", Buffer.alloc(0))
  ])
  const path = join(root, name)
  await writeFile(path, bytes, { flag: "wx", mode: 0o600 })
  return { path, bytes }
}

function pngChunk(type, data) {
  const chunk = Buffer.alloc(12 + data.length)
  chunk.writeUInt32BE(data.length)
  chunk.write(type, 4, 4, "ascii")
  chunk.set(data, 8)
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4)
  return chunk
}

async function run(path, env, mode, fixture) {
  const child = spawn(path, [mode], {
    cwd: env.HOME,
    env,
    stdio: ["pipe", "pipe", "ignore"],
    timeout: 20000,
    killSignal: "SIGKILL"
  })
  let failure
  const failed = (error) => {
    failure ??= error
  }
  child.on("error", failed)
  child.stdin.on("error", failed)
  const closed = new Promise((done) => child.once("close", done))
  const reader = replies(child.stdout)
  try {
    await exerciseSession(child.stdin, reader, mode, fixture)
    child.stdin.end()
    await reader.end()
  } catch (error) {
    child.stdin.destroy()
    child.stdout.destroy()
    if (failure && failure !== error)
      throw new AggregateError([error, failure], mode + " failed", { cause: error })
    throw error
  } finally {
    await closed
  }
  if (failure) throw failure
  assert.equal(child.exitCode, 0, mode + " helper failed: " + (child.signalCode ?? child.exitCode))
}

async function exerciseSession(stdin, reader, mode, fixture) {
  const write = (line) => stdin.write(line + "\n")
  const request = (route, body) => {
    if (body === undefined) write(route)
    else write(route + ":" + JSON.stringify(body))
    return reader.json(route)
  }
  const picture = async (route) => {
    write(route)
    await reader.picture(route)
  }

  const { navigation } = await reader.json("navigation", navigationLimit)
  assert.equal(navigation.connection, mode)
  assert.ok(navigation.harnesses.length > 0)
  assert.equal(navigation.workspaces[0].home.id, sessionId)
  const chat = await request(sessionId)
  assert.equal(chat.route, sessionId)
  assert.equal(chat.ok, true)
  assert.equal(chat.lines.length, 2)

  write("@stage-png:" + fixture.photo.bytes.length)
  stdin.write(fixture.photo.bytes)
  const pasted = await reader.json("clipboard image")
  await exerciseMarkup(request, navigation, pasted.asset)
  if (mode === "read-only") {
    assert.deepEqual(pasted, { route: "@stage", ok: false })
  } else {
    assert.equal(pasted.route, "@stage")
    assert.equal(pasted.ok, true)
    assert.match(pasted.asset.id, uuid)
    assert.match(pasted.asset.name, /^Pasted image .+\.png$/)
    assert.equal(pasted.asset.rgba, pixels.toString("base64"))
    await picture("@picture:draft:" + pasted.asset.id)
    const retired = await request("@stage", { path: "", release: pasted.asset.id })
    assert.deepEqual(retired, { route: "@stage", ok: true })
  }
  checkNoWrites(fixture)
  const selection = { path: fixture.photo.path, release: "" }
  if (mode === "read-only") await checkReadOnly(request, chat, selection)
  else await checkInteractive(request, picture, chat, selection, fixture)
  await exerciseDocument(request, mode, fixture)
  assert.equal(navigation.settings_write === true, mode === "interactive")
  await exerciseSettings(request, mode, fixture)
  await fixture.terminal(request, mode)
  await exerciseImport(request, navigation, fixture)
}

async function exerciseDocument(request, mode, { path, tab, puts }) {
  const page = await request(tab)
  assert.equal(page.ok, true)
  assert.equal(page.document, "Notes\n")
  assert.equal(page.document_save === true, mode === "interactive")
  const save = {
    key: page.document_id,
    version: page.document_version,
    route: tab,
    ticket: "save-1",
    text: "Review changes\n"
  }
  const reply = await request("@save-document", save)
  if (mode === "read-only") {
    assert.equal(reply.ok, false)
    assert.equal(puts.length, 0)
    assert.equal(await readFile(path, "utf8"), "\uFEFFNotes\r\n")
    return
  }
  assert.equal(reply.ok, true)
  assert.equal(reply.ticket, save.ticket)
  assert.equal(reply.key, save.key)
  assert.equal(await readFile(path, "utf8"), "\uFEFFReview changes\r\n")
  assert.equal(puts.length, 1)
  const stale = await request("@save-document", save)
  assert.equal(stale.ok, false)
  assert.equal(puts.length, 1)
  const latest = await request(tab)
  assert.equal(latest.document_version, reply.document_version)
  assert.equal(latest.document, save.text)
}

function prompt(ticket, files) {
  return { session: sessionId, ticket, text, files, retry: false }
}

async function checkReadOnly(request, chat, selection) {
  assert.equal(chat.ticket, undefined)
  const saved = await request("@draft", { chat: sessionId, scope: "", key: "", text: "" })
  assert.deepEqual(saved, { route: "@draft", ok: false })
  const staged = await request("@stage", selection)
  assert.equal(staged.ok, false, "Read-only helper allowed staging")
  assert.deepEqual(staged, { route: "@stage", ok: false })
  const receipt = await request("@send", prompt("none", []))
  assert.deepEqual(receipt, { route: "@send", ok: false })
}

async function checkInteractive(request, picture, chat, selection, fixture) {
  const { ticket } = chat
  assert.match(ticket, uuid)
  const staged = await stagePhoto(request, selection)
  const id = await restorePhoto(request, staged)
  await picture("@picture:draft:" + id)
  checkNoWrites(fixture)

  const receipt = await request("@send", prompt(ticket, [id]))
  assert.deepEqual(receipt, { route: "@send", ok: true, ticket, delivery: "accepted" })
  checkUpload(fixture, ticket)
  publishEcho(fixture)
  const echo = await request(sessionId)
  const preview = checkEcho(echo, ticket, fixture.files[0].record.id)
  await picture("@picture:thumbnail:" + preview)
  await checkLongAnswer(request, fixture.detail, ticket)
}

async function restorePhoto(request, staged) {
  const draft = { chat: sessionId, scope: "", key: "", text: "" }
  const { key } = await request("@draft", draft)
  assert.match(key, uuid)
  const saved = await request("@draft", { ...draft, key, text, files: [staged] })
  assert.equal(saved.ok, true)
  const release = await request("@stage", { path: "", release: staged })
  assert.equal(release.ok, true)
  const restored = await request("@draft", draft)
  assert.equal(restored.draft_text, text)
  assert.equal(restored.draft_missing, undefined)
  assert.equal(restored.draft_assets.length, 1)
  const [asset] = restored.draft_assets
  assert.match(asset.id, uuid)
  assert.notEqual(asset.id, staged)
  assert.equal(asset.name, name)
  assert.equal(asset.rgba, pixels.toString("base64"))
  const cleared = await request("@draft", { ...draft, key })
  assert.equal(cleared.ok, true)
  return asset.id
}

async function stagePhoto(request, selection) {
  const staged = await request("@stage", selection)
  assert.equal(staged.route, "@stage")
  assert.equal(staged.ok, true)
  const { asset } = staged
  assert.match(asset.id, uuid)
  assert.equal(asset.name, name)
  assert.equal(asset.width, width)
  assert.equal(asset.height, height)
  assert.ok(asset.rgba === pixels.toString("base64"), "Incorrect staged photo pixels")

  await unlink(selection.path)
  return asset.id
}

function checkEcho(echo, ticket, fileId) {
  assert.equal(echo.route, sessionId)
  assert.equal(echo.ok, true)
  assert.equal(echo.confirmed, ticket)
  assert.equal(echo.lines.length, 3)
  const line = echo.lines.at(-1)
  assert.equal(line.user, true)
  assert.equal(line.text, text)
  assert.equal(line.outgoing, ticket)
  assert.equal(line.files.length, 1)
  const [file] = line.files
  assert.equal(file.id, fileId)
  assert.equal(file.name, name)
  assert.equal(file.image, true)
  assert.match(file.preview, uuid)
  return file.preview
}

function checkNoWrites({ files, prompts, requests }) {
  assert.equal(files.length, 0)
  assert.equal(prompts.length, 0)
  assert.ok(requests.every((q) => q.startsWith("GET /v1/")))
}

function checkUpload({ files, prompts, photo, root }, ticket) {
  assert.equal(files.length, 1)
  const [{ record, data, length }] = files
  const sizeBytes = photo.bytes.length
  assert.equal(length, String(sizeBytes))
  assert.ok(data.equals(photo.bytes), "Uploaded PNG differs from the selected file")
  assert.match(record.id, uuid)
  assert.equal(record.name, name)
  assert.equal(record.mimeType, mimeType)
  assert.equal(record.sizeBytes, sizeBytes)
  assert.equal(record.kind, "image")

  assert.equal(prompts.length, 1)
  const [body] = prompts
  assert.equal(body.messageId, ticket)
  assert.equal(body.text, text)
  assert.deepEqual(body.attachments, [
    { fileId: record.id, name, kind: "image", mimeType, sizeBytes }
  ])
  assert.ok(!JSON.stringify(body).includes(root), "Prompt exposed the fixture path")
}

function publishEcho({ detail, files, prompts, routes }) {
  const [{ record, data }] = files
  routes["GET /v1/files/" + record.id] = () => ({
    status: 200,
    headers: { "Content-Type": mimeType, "Content-Length": String(data.length) },
    bytes: data
  })
  const { messageId, text: sentText, attachments } = prompts[0]
  const sequence = detail.items.at(-1).sequence + 1
  detail.items.push({
    ...detail.items[0],
    id: randomUUID(),
    sequence,
    messageId,
    text: sentText,
    attachments
  })
  mirrorTranscript(detail)
  detail.eventCursor++
}

async function checkLongAnswer(request, detail, firstTicket) {
  const id = randomUUID()
  const messageId = randomUUID()
  const answer = "An example from the palette. ".repeat(400) + "End of answer."
  const field = {
    name: "text",
    encoding: "text",
    sizeBytes: 2 * answer.length,
    revision: 2,
    generation: 0
  }
  const turn = {
    ...detail.items[1],
    id,
    messageId,
    sequence: detail.items.at(-1).sequence + 1,
    text: answer,
    isGenerating: true,
    textRevision: field.revision,
    textGeneration: field.generation,
    textResource: { itemId: id, entryKey: "message::" + messageId, fields: [field] }
  }
  detail.items.push(turn)
  mirrorTranscript(detail)
  detail.eventCursor++
  const draft = await request(sessionId)
  assert.equal(draft.ticket, undefined)
  assert.equal(draft.following, true)
  assert.equal(draft.lines.at(-1).message, id)
  assert.equal(draft.lines.at(-1).text, answer)
  assert.equal(draft.lines.at(-1).streaming, true)

  turn.isGenerating = false
  turn.stopReason = "end_turn"
  mirrorTranscript(detail)
  detail.eventCursor++
  const completed = await request(sessionId)
  assert.equal(completed.following, false)
  assert.equal(completed.lines.length, 4)
  assert.equal(completed.lines.at(-1).message, id)
  assert.equal(completed.lines.at(-1).text, answer)
  assert.equal(completed.lines.at(-1).streaming, undefined)
  assert.match(completed.ticket, uuid)
  assert.notEqual(completed.ticket, firstTicket)
}

function checkRequests({ files, prompts, requests, path, root }) {
  assert.equal(files.length, 1)
  assert.equal(prompts.length, 1)
  assert.deepEqual(
    requests.filter((q) => !q.startsWith("GET /v1/")),
    [
      "POST /v1/files?name=" + encodeURIComponent(name),
      "POST /v1/sessions/" + sessionId + "/prompt",
      "PUT /v1/fs/document?" + new URLSearchParams({ path }),
      "PUT /v1/skills/review",
      "POST /v1/terminals",
      ...importWrites(root)
    ]
  )
  assert.deepEqual(
    requests.filter((q) => q.startsWith("GET /v1/files/")),
    ["GET /v1/files/" + files[0].record.id]
  )
}

function replies(stdout) {
  const stream = stdout[Symbol.asyncIterator]()
  let pending = Buffer.alloc(0)

  async function fill(label) {
    if (pending.length) return
    const next = await stream.next()
    assert.ok(!next.done, "Unexpected EOF reading " + label)
    pending = next.value
  }

  async function json(label, limit = replyLimit) {
    const parts = []
    let length = 0
    while (true) {
      await fill(label)
      const newline = pending.indexOf(10)
      const count = newline < 0 ? pending.length : newline
      length += count
      assert.ok(length < limit, "Oversized " + label + " reply")
      parts.push(pending.subarray(0, count))
      pending = pending.subarray(count + 1)
      if (newline >= 0) break
    }
    try {
      const decoder = new TextDecoder("utf-8", { fatal: true })
      return JSON.parse(decoder.decode(Buffer.concat(parts, length)))
    } catch (cause) {
      throw new Error("Invalid JSON reading " + label, { cause })
    }
  }

  async function bytes(size, route) {
    const result = Buffer.alloc(size)
    let offset = 0
    while (offset < size) {
      await fill(route)
      const count = pending.copy(result, offset)
      pending = pending.subarray(count)
      offset += count
    }
    return result
  }

  async function picture(route) {
    const header = await bytes(4, route)
    assert.equal(header.readUInt16BE(), width, "Incorrect width for " + route)
    assert.equal(header.readUInt16BE(2), height, "Incorrect height for " + route)
    const rgba = await bytes(width * height * 4, route)
    assert.ok(rgba.equals(pixels), "Incorrect pixels for " + route)
    assert.equal((await bytes(1, route))[0], 0, "Unexpected layers for " + route)
  }

  async function end() {
    assert.equal(pending.length, 0, "Trailing helper bytes")
    assert.ok((await stream.next()).done, "Trailing helper output")
  }

  return { json, picture, end }
}

function reportFailure(error) {
  if (error instanceof AggregateError) {
    for (const cause of error.errors) reportFailure(cause)
    return
  }
  console.error(error.stack)
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  try {
    assert.equal(process.argv.length, 3, "Usage: node exercise.mjs <helper>")
    await exerciseHelper(process.argv[2])
  } catch (error) {
    process.exitCode = 1
    reportFailure(error)
  }
}
