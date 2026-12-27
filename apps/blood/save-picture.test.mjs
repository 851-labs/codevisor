import assert from "node:assert/strict"
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile
} from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, sep } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

import { savePicture } from "./save-picture.mjs"
import { Selections } from "./staging.mjs"

const sharp = createRequire(new URL("../server/package.json", import.meta.url))("sharp")
const icon = fileURLToPath(new URL("../www/public/codevisor-icon.png", import.meta.url))
const png = await readFile(icon)
const key = "256bdef4-b470-4afb-8411-6769a9a5b980"
const route = "@save-picture"
const prefix = route + ":"

function request(path, overrides = {}) {
  return prefix + JSON.stringify({ key, delivered: true, path, ...overrides })
}

async function directory(t) {
  const root = await mkdtemp(join(tmpdir(), "blood-save-picture-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  return realpath(root)
}

function selections(t, send) {
  const files = new Selections({ send })
  t.after(() => files.close())
  return files
}

test("saving a draft uses a fresh copy of the retained original without uploading", async (t) => {
  const root = await directory(t)
  const source = join(root, "input.jpg")
  const path = join(root, "Portrait 🌱.JPEG")
  const jpeg = await sharp(png).withMetadata({ orientation: 6 }).jpeg().toBuffer()
  await writeFile(source, jpeg)

  const calls = []
  const files = selections(t, () => calls.push("upload"))
  const { id } = await files.stage(source)
  await writeFile(source, "replaced")
  const copy = await files.original(id)
  assert.deepEqual(copy, jpeg)
  copy.fill(0)

  const line = request(path, { key: id, delivered: false })
  const reply = await savePicture(line, files, () => calls.push("chat"))
  assert.deepEqual(reply, { route, ok: true, key: id })
  assert.deepEqual(calls, [])
  assert.deepEqual(await readFile(path), jpeg)
  const info = await lstat(path)
  assert.ok(info.isFile())
  assert.equal(info.nlink, 1)
  if (process.platform !== "win32") assert.equal(info.mode & 0o777, 0o600)
  assert.deepEqual((await readdir(root)).toSorted(), ["Portrait 🌱.JPEG", "input.jpg"])
})

test("a released, closed or non-image selection cannot provide original bytes", async (t) => {
  const root = await directory(t)
  const disguised = join(root, "notes.txt")
  await writeFile(disguised, png)
  const files = selections(t)
  const text = await files.stage(disguised)
  await assert.rejects(files.original(text.id))
  await assert.rejects(files.original(icon))

  const first = await files.stage(icon)
  const second = await files.stage(icon)
  const pending = files.original(first.id)
  await Promise.all([assert.rejects(pending), files.release(first.id)])
  await assert.rejects(files.original(first.id))
  const remaining = files.original(second.id)
  await Promise.all([assert.rejects(remaining), files.close()])
  await assert.rejects(files.original(second.id))

  const line = request(join(root, "expired.png"), { key: first.id, delivered: false })
  const reply = await savePicture(line, files, () => png)
  assert.deepEqual(reply, { route, ok: false, key: first.id })
  assert.deepEqual(await readdir(root), ["notes.txt"])
})

test("delivered saves read only the chat token and preserve the exact byte view", async (t) => {
  const root = await directory(t)
  const calls = []
  const files = { original: () => calls.push("draft"), picture: () => calls.push("pixels") }
  const jpeg = await sharp(png).jpeg().toBuffer()
  const images = [
    ["icon.PNG", png],
    ["photo.jpg", jpeg],
    ["photo.jpe", jpeg],
    ["photo.jfif", jpeg],
    ["pixel.gif", Buffer.from("R0lGODdhAQABAIAAAP///wAAACwAAAAAAQABAAACAkQBADs=", "base64")],
    ["animation.gif", await sharp(png).gif().toBuffer()],
    ["white space.webp", await sharp(png).webp().toBuffer()]
  ]
  for (const [name, bytes] of images) {
    const path = join(root, name)
    const frame = new Uint8Array(bytes.length + 4)
    frame.set(bytes, 2)
    const reply = await savePicture(request(path), files, async (token) => {
      calls.push(token)
      return frame.subarray(2, -2)
    })
    assert.deepEqual(reply, { route, ok: true, key })
    assert.deepEqual(await readFile(path), bytes)
  }
  assert.deepEqual(
    calls,
    images.map(() => key)
  )
})

test("only an exact save command can request bytes from either source", async (t) => {
  const root = await directory(t)
  const path = join(root, "picture.png")
  const body = JSON.stringify({ key, delivered: false, path })
  const calls = []
  const files = { original: (id) => calls.push(["draft", id]) }
  const chat = (id) => calls.push(["chat", id])
  for (const line of [
    undefined,
    null,
    1,
    "",
    body,
    "@picture:draft:" + key,
    "@stage:" + body,
    "@send:" + body,
    " " + prefix + body,
    prefix + "{",
    prefix + "null",
    prefix + "[" + body + "]",
    prefix + body + "\n@send:{}",
    prefix + "\r" + body,
    prefix + '{"path":"","delivered":true,' + body.slice(1),
    prefix + '{"\\u006bey":"spoof",' + body.slice(1),
    prefix + '{"__proto__":{},' + body.slice(1),
    request(path, { release: key }),
    request(path, { key: undefined }),
    request(path, { key: key.toUpperCase() }),
    request(path, { key: [key] }),
    request(path, { key: path }),
    request(path, { key: key + "\n" }),
    request(path, { delivered: undefined }),
    request(path, { delivered: "false" }),
    request(path, { delivered: 1 }),
    request(undefined),
    request(null),
    request([path])
  ]) {
    assert.deepEqual(await savePicture(line, files, chat), { route, ok: false, key: "" })
  }
  assert.deepEqual(calls, [])
  assert.deepEqual(await readdir(root), [])
})

test("the 64 KiB limit counts UTF-8 bytes including the route", async (t) => {
  const root = await directory(t)
  const path = join(root, "🌱.png")
  const line = request(path)
  const limit = line + " ".repeat(64 * 1024 - Buffer.byteLength(line))
  const calls = []
  const read = (id) => {
    calls.push(id)
    return png
  }
  assert.deepEqual(await savePicture(limit + " ", undefined, read), { route, ok: false, key: "" })
  assert.deepEqual(calls, [])
  assert.deepEqual(await savePicture(limit, undefined, read), { route, ok: true, key })
  assert.deepEqual(calls, [key])
  assert.deepEqual(await readFile(path), png)
})

test("cancelled, non-local and unsafe destinations never trigger a read", async (t) => {
  const root = await directory(t)
  const nested = join(root, "nested")
  await mkdir(nested)
  const calls = []
  for (const path of [
    "",
    "relative.png",
    "file://" + join(root, "file.png"),
    "https://example.invalid/image.png",
    root + sep + "." + sep + "dot.png",
    nested + sep + ".." + sep + "other.png",
    join(root, "missing", "new.png"),
    join(root, "line\nbreak.png"),
    join(root, "null\0.png"),
    join(root, "\ud800.png"),
    join(root, "photo\u202egnp.png"),
    join(root, "missing-extension"),
    join(root, ".png"),
    join(root, "file.png.command"),
    join(root, "photo.svg"),
    join(root, "photo.png ")
  ]) {
    const reply = await savePicture(request(path), undefined, (id) => calls.push(id))
    assert.deepEqual(reply, { route, ok: false, key })
  }
  assert.deepEqual(calls, [])
  assert.deepEqual(await readdir(root), ["nested"])
  assert.deepEqual(await readdir(nested), [])
})

test("rejects mismatched extensions, unsupported signatures and non-byte results", async (t) => {
  const root = await directory(t)
  for (const [name, bytes] of [
    ["wrong.jpg", png],
    ["wrong.png", await sharp(png).gif().toBuffer()],
    ["empty.png", Buffer.alloc(0)],
    ["fake.png", Buffer.from("89504e47", "hex")],
    ["fake.jpg", Buffer.from("ffd800", "hex")],
    ["fake.gif", Buffer.from("GIF88a")],
    ["fake.webp", Buffer.from("junk1234WEBP")],
    ["fake.webp", Buffer.from("RIFF1234WAVE")],
    ["vector.png", Buffer.from("<svg/>")],
    ["encoded.png", png.toString("base64")],
    ["pixels.png", { width: 1, height: 1, pixels: png }],
    ["empty.png", null]
  ]) {
    const reply = await savePicture(request(join(root, name)), undefined, () => bytes)
    assert.deepEqual(reply, { route, ok: false, key })
  }
  assert.deepEqual(await readdir(root), [])
})

test("an original can be exactly 32 MiB but cannot exceed it even by a byte", async (t) => {
  const root = await directory(t)
  const path = join(root, "large.png")
  const limit = 32 * 1024 * 1024
  const bytes = Buffer.alloc(limit + 1)
  png.copy(bytes)
  const line = request(path)
  assert.deepEqual(await savePicture(line, undefined, () => bytes), { route, ok: false, key })
  assert.deepEqual(await readdir(root), [])
  const reply = await savePicture(line, undefined, () => bytes.subarray(0, limit))
  assert.deepEqual(reply, { route, ok: true, key })
  assert.equal((await lstat(path)).size, limit)
})

test("cancelled and failed chat reads leave no files and never use a draft", async (t) => {
  const root = await directory(t)
  const line = request(join(root, "cancel.png"))
  const calls = []
  const files = { original: () => calls.push("draft") }
  for (const error of [new DOMException("Stopped", "AbortError"), new Error("Expired " + root)]) {
    const reply = await savePicture(line, files, async (id) => {
      calls.push(id)
      throw error
    })
    assert.deepEqual(reply, { route, ok: false, key })
  }
  assert.deepEqual(await savePicture(line, files), { route, ok: false, key })
  assert.deepEqual(calls, [key, key])
  assert.deepEqual(await readdir(root), [])
})

test("an existing destination or one created during a read is never overwritten", async (t) => {
  const root = await directory(t)
  const path = join(root, "occupied.png")
  const line = request(path)
  const calls = []
  const reply = await savePicture(line, undefined, async (id) => {
    calls.push(id)
    await writeFile(path, "keep", { flag: "wx" })
    return png
  })
  assert.deepEqual(reply, { route, ok: false, key })
  const duplicate = await savePicture(line, undefined, (id) => calls.push(id))
  assert.deepEqual(duplicate, { route, ok: false, key })
  assert.deepEqual(calls, [key])
  assert.equal(await readFile(path, "utf8"), "keep")
  assert.deepEqual(await readdir(root), ["occupied.png"])
})

test("two competing saves publish just one complete original", async (t) => {
  const root = await directory(t)
  const path = join(root, "shared.png")
  const small = await sharp(png).resize(1, 1).png().toBuffer()
  const line = request(path)
  const replies = await Promise.all([
    savePicture(line, undefined, () => png),
    savePicture(line, undefined, () => small)
  ])
  assert.equal(replies.filter((reply) => reply.ok).length, 1)
  const winner = replies[0].ok ? png : small
  assert.deepEqual(await readFile(path), winner)
  assert.deepEqual(await readdir(root), ["shared.png"])
})

test("symlinked ancestors and destination links are rejected before reading", async (t) => {
  const root = await directory(t)
  const folder = join(root, "actual")
  const alias = join(root, "alias")
  await mkdir(join(folder, "nested"), { recursive: true })
  await symlink(folder, alias, process.platform === "win32" ? "junction" : "dir")
  const paths = [join(alias, "direct.png"), join(alias, "nested", "indirect.png")]
  if (process.platform !== "win32") {
    const dangling = join(root, "dangling.png")
    await symlink(join(folder, "missing.png"), dangling)
    paths.push(dangling)
  }

  const calls = []
  for (const path of paths) {
    const reply = await savePicture(request(path), undefined, (id) => calls.push(id))
    assert.deepEqual(reply, { route, ok: false, key })
  }
  assert.deepEqual(calls, [])
  assert.deepEqual(await readdir(folder), ["nested"])
  assert.deepEqual(await readdir(join(folder, "nested")), [])
})

test("replacing the chosen directory during a read cancels publication", async (t) => {
  const root = await directory(t)
  const chosen = join(root, "chosen")
  const moved = join(root, "moved")
  await mkdir(chosen)
  const line = request(join(chosen, "moved.png"))
  const reply = await savePicture(line, undefined, async () => {
    await rename(chosen, moved)
    await mkdir(chosen)
    return png
  })
  assert.deepEqual(reply, { route, ok: false, key })
  assert.deepEqual(await readdir(chosen), [])
  assert.deepEqual(await readdir(moved), [])
})
