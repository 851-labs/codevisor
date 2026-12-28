import assert from "node:assert/strict"
import {
  link,
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  symlink,
  truncate,
  utimes,
  writeFile
} from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, parse, sep } from "node:path"
import { test } from "node:test"

import { imageFile, readWorkspaceImage } from "./workspace-image.mjs"

const sharp = createRequire(new URL("../server/package.json", import.meta.url))("sharp")
const pixels = Buffer.from([24, 75, 188, 96])
const maximum = 32 * 1024 * 1024

async function fixture(t, name = "photo.png", bytes) {
  const directory = await mkdtemp(join(tmpdir(), "blood-workspace-image-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const base = await realpath(directory)
  const root = join(base, ".codevisor", "checkout")
  const folder = join(root, "docs", "assets")
  await mkdir(folder, { recursive: true })

  const path = join(folder, name)
  bytes ??= await sharp(pixels, { raw: { width: 1, height: 1, channels: 4 } })
    .png()
    .toBuffer()
  await writeFile(path, bytes)
  return { base, root, folder, path, bytes }
}

function response(bytes, { body = bytes, type = "image/png", status = 200 } = {}) {
  return new Response(body, {
    status,
    headers: { "Content-Type": type, "Content-Length": String(bytes.length) }
  })
}

function observedStream(events, ...chunks) {
  return new ReadableStream(
    {
      pull(controller) {
        if (!chunks.length) {
          events.push("end")
          controller.close()
          return
        }
        events.push("read")
        controller.enqueue(chunks.shift())
      },
      cancel() {
        events.push("cancel")
      }
    },
    { highWaterMark: 0 }
  )
}

function read({ root, path, bytes }, overrides) {
  return readWorkspaceImage({
    root,
    path,
    async verify() {},
    async download() {
      return response(bytes)
    },
    ...overrides
  })
}

async function denied(file, overrides) {
  await assert.rejects(read(file, overrides), (error) => {
    assert.equal(error.constructor, Error)
    assert.equal(error.message, "Image unavailable")
    assert.equal(error.cause, undefined)
    assert.equal(error.path, undefined)
    return true
  })
}

async function deniedResponse(file, result) {
  const requests = []
  await denied(file, {
    async download(path) {
      requests.push(path)
      return result
    }
  })
  assert.deepEqual(requests, [file.path])
}

async function deniedBeforeDownload(file, overrides) {
  const requests = []
  await denied(file, {
    ...overrides,
    async download(path) {
      requests.push(path)
      return response(file.bytes)
    }
  })
  assert.deepEqual(requests, [])
}

test("image titles are visible unpadded basenames in the four workspace formats", () => {
  for (const title of ["A #1 & 2%.PnG", "a.jpg", "🌱.JPEG", "sample.v2.WebP"])
    assert.equal(imageFile(title), true, title)

  for (const title of [
    null,
    ["a.png"],
    "",
    ".png",
    ".private.png",
    " photo.png",
    "photo.png ",
    "a/b.png",
    "a\\b.png",
    "a:b.jpg",
    "a\nb.png",
    "a\u202eb.jpg",
    "a\ud800.webp",
    "\u200b.png",
    "λ".repeat(126) + ".png",
    "a.gif",
    "a.jfif",
    "a.svg",
    "a.png.zip"
  ])
    assert.equal(imageFile(title), false, String(title))
})

test("an image under a hidden checkout ancestor returns only verified RGBA pixels", async (t) => {
  const file = await fixture(t, "🌱 #1.PnG")
  const modified = 1_700_000_000.125
  await utimes(file.path, modified, modified)
  const events = []
  const { bytes } = file
  const body = observedStream(events, bytes.subarray(0, 3), bytes.subarray(3))
  const result = response(bytes, { body })
  const micros = (modified * 1_000_000).toString(16)
  result.headers.set("Content-Disposition", "inline; filename*=UTF-8''%F0%9F%8C%B1%20%231.PnG")
  result.headers.set("ETag", '"' + bytes.length.toString(16) + "-" + micros + '"')
  result.headers.set("Last-Modified", new Date(modified * 1000).toUTCString())

  const picture = await read(file, {
    async verify() {
      events.push("verify")
    },
    async download(path) {
      events.push(path)
      return result
    }
  })
  assert.deepEqual(picture, { width: 1, height: 1, pixels })
  assert.deepEqual(events, ["verify", file.path, "read", "read", "end", "verify"])
})

test("JPEG aliases and WebP use server MIME types and the bounded picture decoder", async (t) => {
  const create = { width: 4096, height: 4, channels: 3, background: "#000000" }
  for (const [name, format] of [
    ["a.JPG", "jpeg"],
    ["a.jpeg", "jpeg"],
    ["a.WEBP", "webp"]
  ]) {
    const bytes = await sharp({ create }).toFormat(format).toBuffer()
    const file = await fixture(t, name, bytes)
    const picture = await read(file, {
      async download() {
        return response(bytes, { type: "image/" + format })
      }
    })
    assert.equal(picture.width, 2048)
    assert.equal(picture.height, 2)
    assert.equal(picture.pixels.length, 2048 * 2 * 4)
  }
})

test("only canonical visible files strictly below the checkout reach download", async (t) => {
  const file = await fixture(t)
  const { root, path, folder, bytes } = file
  const sibling = root + "-other"
  const hidden = join(root, ".private")
  await mkdir(sibling)
  await mkdir(hidden)
  await mkdir(join(folder, "directory.png"))
  const ineligible = [
    join(sibling, "photo.png"),
    join(hidden, "photo.png"),
    join(folder, ".photo.png"),
    join(folder, " photo.png"),
    join(folder, "photo.gif")
  ]
  for (const other of ineligible) await writeFile(other, bytes)

  for (const change of [
    { root: "checkout" },
    { root: parse(root).root },
    { root: path },
    { root: root + sep + "." },
    { path: "photo.png" },
    { path: folder + sep + "." + sep + "photo.png" },
    { path: folder + sep + sep + "photo.png" },
    { path: folder + sep + ".." + sep + "assets" + sep + "photo.png" },
    { path: join(folder, "directory.png") },
    { path: join(folder, "absent.png") },
    ...ineligible.map((name) => ({ path: name }))
  ])
    await deniedBeforeDownload(file, change)
})

test("root, directory and leaf aliases and multiply linked files never download", async (t) => {
  const file = await fixture(t)
  const { base, root, folder, path } = file
  const alias = join(base, "alias")
  const nested = join(root, "alias")
  const kind = process.platform === "win32" ? "junction" : "dir"
  await symlink(root, alias, kind)
  await symlink(folder, nested, kind)

  const throughAlias = join(alias, "docs", "assets", "photo.png")
  await deniedBeforeDownload(file, { root: alias, path: throughAlias })
  await deniedBeforeDownload(file, { path: join(nested, "photo.png") })
  if (process.platform !== "win32") {
    const leaf = join(folder, "link.png")
    await symlink(path, leaf)
    await deniedBeforeDownload(file, { path: leaf })
  }

  await link(path, join(base, "other.png"))
  await deniedBeforeDownload(file)
})

test("only positive file sizes through 32 MiB are eligible for a download", async (t) => {
  const file = await fixture(t)
  const sizes = []
  for (const size of [0, maximum, maximum + 1]) {
    await truncate(file.path, size)
    await denied(file, {
      async download() {
        sizes.push(size)
        return response(file.bytes)
      }
    })
  }
  assert.deepEqual(sizes, [maximum])
})

test("conflicting response metadata cancels the stream before the first read", async (t) => {
  const file = await fixture(t)
  const size = file.bytes.length
  for (const [key, value] of [
    ["status", 206],
    ["status", 404],
    ["redirected", true],
    ["content-length", null],
    ["content-length", String(size + 1)],
    ["content-length", size + ".0"],
    ["content-type", null],
    ["content-type", "image/jpeg"],
    ["content-type", "image/png; charset=utf-8"],
    ["content-range", "bytes 0-1/2"],
    ["content-encoding", "gzip"],
    ["transfer-encoding", "chunked"],
    ["content-disposition", "inline; filename*=UTF-8''other.png"],
    ["etag", '"changed"'],
    ["last-modified", "invalid"]
  ]) {
    const events = []
    const body = observedStream(events, file.bytes)
    const status = key === "status" ? value : 200
    const result = response(file.bytes, { body, status })
    if (key === "redirected") Object.defineProperty(result, key, { value })
    else if (value === null) result.headers.delete(key)
    else if (key !== "status") result.headers.set(key, value)

    await deniedResponse(file, result)
    assert.deepEqual(events, ["cancel"], key)
  }
})

test("the stream must end at the advertised size even when a complete PNG arrived", async (t) => {
  const file = await fixture(t)
  const { bytes } = file
  for (const extra of [Uint8Array.of(1), "invalid"]) {
    const events = []
    const body = observedStream(events, bytes, extra)
    await deniedResponse(file, response(bytes, { body }))
    assert.deepEqual(events, ["read", "read", "cancel"])
  }

  const padded = Buffer.concat([bytes, Uint8Array.of(0)])
  await writeFile(file.path, padded)
  await deniedResponse(file, response(padded, { body: bytes }))
})

test("missing, consumed and interrupted bodies cannot produce an image", async (t) => {
  const file = await fixture(t)
  const used = response(file.bytes)
  await used.body.cancel()
  await deniedResponse(file, used)
  await deniedResponse(file, response(file.bytes, { body: null }))
  const body = new ReadableStream({
    pull(controller) {
      controller.error(new Error(file.path))
    }
  })
  await deniedResponse(file, response(file.bytes, { body }))
})

test("matching headers cannot authorize a different raster or a broken image", async (t) => {
  const file = await fixture(t)
  const mislabeled = await fixture(t, "photo.jpg", file.bytes)
  await deniedResponse(mislabeled, response(file.bytes, { type: "image/jpeg" }))
  for (const bytes of [Buffer.from("<svg/>"), file.bytes.subarray(0, 8)]) {
    await writeFile(file.path, bytes)
    await deniedResponse(file, response(bytes))
  }
})

test("authorization failure at either check and download errors stay private", async (t) => {
  const file = await fixture(t)
  const steps = ["before", "download", "after"]
  for (const stop of steps) {
    const events = []
    function visit(step) {
      events.push(step)
      if (stop === step) throw new Error(file.path)
    }
    await denied(file, {
      async verify() {
        visit(events.length ? "after" : "before")
      },
      async download() {
        visit("download")
        return response(file.bytes)
      }
    })
    assert.deepEqual(events, steps.slice(0, steps.indexOf(stop) + 1))
  }
})

test("unrelated sibling changes do not invalidate a verified image", async (t) => {
  const file = await fixture(t)
  const result = await read(file, {
    async download() {
      await writeFile(join(file.folder, "other.txt"), "An unrelated file.")
      await writeFile(join(file.root, "notes.md"), "New notes")
      return response(file.bytes)
    }
  })
  assert.deepEqual(result.pixels, pixels)
})

test("a timestamp change during the initial verification prevents download", async (t) => {
  const file = await fixture(t)
  await utimes(file.path, 1, 1)
  const events = []
  await denied(file, {
    async verify() {
      await utimes(file.path, 2, 2)
      events.push("changed")
    },
    async download() {
      events.push("download")
      return response(file.bytes)
    }
  })
  assert.deepEqual(events, ["changed"])
})

test("file replacement during download cancels even a matching response", async (t) => {
  const file = await fixture(t)
  const events = []
  await denied(file, {
    async download(path) {
      await rename(path, join(file.base, "original.png"))
      await writeFile(path, file.bytes)
      return response(file.bytes, { body: observedStream(events, file.bytes) })
    }
  })
  assert.deepEqual(events, ["cancel"])
})

test("a new hard link or a size change during streaming invalidates the file", async (t) => {
  for (const change of [
    ({ path, base }) => link(path, join(base, "alias.png")),
    ({ path, bytes }) => truncate(path, bytes.length + 1)
  ]) {
    const file = await fixture(t)
    let changed = false
    const body = new ReadableStream(
      {
        async pull(controller) {
          controller.enqueue(file.bytes)
          await change(file)
          changed = true
          controller.close()
        }
      },
      { highWaterMark: 0 }
    )
    await deniedResponse(file, response(file.bytes, { body }))
    assert.equal(changed, true)
  }
})

test("replacing the root or a parent during final verification invalidates the file", async (t) => {
  for (const parts of [["docs"], ["docs", "assets"], ["docs", "assets", "photo.png"]]) {
    const file = await fixture(t)
    const parent = join(file.root, ...parts.slice(0, -1))
    const child = parts.at(-1)
    const moved = join(file.base, "previous")
    let checks = 0
    let restored = false
    await denied(file, {
      async verify() {
        checks++
        if (checks !== 2) return
        await rename(parent, moved)
        await mkdir(parent)
        await rename(join(moved, child), join(parent, child))
        restored = true
      }
    })
    assert.equal(restored, true)
  }
})
