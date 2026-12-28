import assert from "node:assert/strict"
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import {
  copyResponse,
  originalResponse,
  pictureResponse,
  workspaceResponse
} from "./picture-wire.mjs"
import { savePicture } from "./save-picture.mjs"

const key = "de66e22e-3e67-4ec1-b7ca-b2b4a3ac5cb0"
const route = "@save-workspace-picture"
const copy = "@copy-picture:workspace:" + key
const failure = [Buffer.alloc(4)]
const sharp = createRequire(new URL("../server/package.json", import.meta.url))("sharp")

async function folder(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "blood-export-")))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

function saveRequest(path, extra = {}) {
  return route + ":" + JSON.stringify({ key, path, ...extra })
}

function original() {
  return sharp({
    create: {
      width: 2429,
      height: 2,
      channels: 4,
      background: { r: 120, g: 74, b: 15, alpha: 0.4 }
    }
  })
    .webp({ lossless: true })
    .toBuffer()
}

test("the workspace image carries only its fitted pixels and a single opaque export key", async () => {
  const pixels = Buffer.from([1, 2, 3, 4])
  const load = async (exportKey) =>
    workspaceResponse("@workspace-picture:preview:1", async () => ({
      width: 1,
      height: 1,
      pixels,
      exportKey
    }))
  assert.deepEqual(
    Buffer.concat(await load(key)),
    Buffer.concat([Buffer.from([0, 1, 0, 1]), pixels, Buffer.from([0]), Buffer.from(key)])
  )
  for (const invalid of ["", undefined, "file:123", key + "\n", key.toUpperCase(), [key]])
    assert.deepEqual(await load(invalid), failure)
})

test("the native download and share path receives only the selected original", async () => {
  const bytes = await original()
  const calls = []
  const read = (id) => {
    calls.push(id)
    return bytes
  }
  const request = "@workspace-original:" + key
  const [header, body] = await originalResponse(request, read)
  assert.equal(header.readUInt32BE(), bytes.length)
  assert.deepEqual(body, bytes)
  for (const bad of [
    request + "#",
    "@workspace-original:file:7",
    "@picture:chat:" + key,
    request + "\n"
  ]) {
    assert.deepEqual(await originalResponse(bad, read), failure)
  }
  assert.deepEqual(calls, [key])
  assert.deepEqual(await originalResponse(request), failure)
  assert.deepEqual(await originalResponse(request, () => Buffer.alloc(5)), failure)
})

test("Copy uses the verified workspace original at full resolution and never accesses chat or draft", async () => {
  const calls = []
  const source = await original()
  const other = () => calls.push("wrong")
  const result = await copyResponse(copy, { original: other }, other, (token) => {
    calls.push(token)
    return source
  })
  assert.deepEqual(calls, [key])
  assert.equal(result[0].readUInt32BE(), result[1].length)
  const png = await sharp(result[1]).metadata()
  assert.equal(png.format, "png")
  assert.equal(png.width, 2429)
  assert.deepEqual(await sharp(result[1]).raw().toBuffer(), await sharp(source).raw().toBuffer())
})

test("unavailable or malformed references cannot reuse another copy source", async () => {
  const calls = []
  const read = () => calls.push("read")
  for (const invalid of [
    copy + ":1040x780@2000",
    copy + ".webp",
    copy + "\n",
    "@copy-picture:workspace:file:abc",
    copy.toUpperCase()
  ]) {
    assert.deepEqual(await copyResponse(invalid, { original: read }, read, read), failure)
  }
  assert.deepEqual(
    await pictureResponse("@picture:workspace:" + key, { picture: read }, read),
    failure
  )
  assert.deepEqual(await copyResponse(copy, { original: read }, read), failure)
  assert.deepEqual(
    await copyResponse(copy, { original: read }, read, () => {
      throw new Error("expired")
    }),
    failure
  )
  assert.deepEqual(calls, [])
})

test("Save As writes exact original bytes to the selected new file and cannot overwrite it", async (t) => {
  const path = join(await folder(t), "Photo #4 🌱.webp")
  const source = await original()
  const calls = []
  const other = () => calls.push("wrong")
  const read = (token) => {
    calls.push(token)
    return source
  }
  const save = () => savePicture(saveRequest(path), { original: other }, other, read)
  assert.deepEqual(await save(), { route, ok: true, key })
  assert.deepEqual(await readFile(path), source)
  if (process.platform !== "win32") assert.equal((await stat(path)).mode & 0o777, 0o600)
  await writeFile(path, "replacement")
  assert.deepEqual(await save(), { route, ok: false, key })
  assert.equal(await readFile(path, "utf8"), "replacement")
  assert.deepEqual(calls, [key])
})

test("only an explicit workspace request can use the displayed image", async (t) => {
  const root = await folder(t)
  const path = join(root, "New.png")
  const calls = []
  const read = () => calls.push("read")
  for (const extra of [
    { key: "preview:7" },
    { key: key + " " },
    { url: "https://example.invalid" },
    { delivered: true },
    { delivered: false },
    { path: "relative.png" }
  ]) {
    assert.equal(
      (await savePicture(saveRequest(path, extra), { original: read }, read, read)).ok,
      false
    )
  }
  assert.deepEqual(calls, [])
  for (const originalBytes of [
    original,
    () => Buffer.from("invalid"),
    () => {
      throw new Error("stale")
    }
  ]) {
    const result = await savePicture(saveRequest(path), undefined, undefined, originalBytes)
    assert.deepEqual(result, { route, ok: false, key })
    await assert.rejects(stat(path), { code: "ENOENT" })
  }
})
