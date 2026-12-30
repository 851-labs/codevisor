import assert from "node:assert/strict"
import {
  chmod,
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
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { test } from "node:test"

import { copyChatFile } from "./chat-file-copy.mjs"

const bytes = Buffer.from("%PDF-1.7\nsynthetic")
const file = Object.freeze({
  name: "Café notes.pdf",
  fileId: "file-1",
  kind: "file",
  mimeType: "application/pdf",
  sizeBytes: bytes.length
})
const denied = { message: "Chat file unavailable" }
const limit = 500 * 1024 * 1024

async function directory(t) {
  const root = await mkdtemp(join(tmpdir(), "blood-copy-"))
  const key = process.platform === "win32" ? "TEMP" : "TMPDIR"
  const previous = process.env[key]
  t.after(async () => {
    if (previous === undefined) delete process.env[key]
    else process.env[key] = previous
    await rm(root, { recursive: true, force: true })
  })
  process.env[key] = root
  return realpath(root)
}

function response(body = bytes, source = file, status = 200) {
  const headers = { "content-length": String(source.sizeBytes), "content-type": source.mimeType }
  return new Response(body, { headers, status })
}

function copy(options = {}) {
  return copyChatFile({
    file,
    verify: async () => {},
    download: async () => response(),
    ...options
  })
}

function stream(...chunks) {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    }
  })
}

function stalled(...chunks) {
  const waiting = Promise.withResolvers()
  const cancelled = Promise.withResolvers()
  const body = new ReadableStream(
    {
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk)
      },
      pull: waiting.resolve,
      cancel: cancelled.resolve
    },
    { highWaterMark: 0 }
  )
  return { body, waiting: waiting.promise, cancelled: cancelled.promise }
}

test("Save As publishes the verified original exclusively and disposal leaves it intact", async (t) => {
  const folder = await directory(t)
  const path = join(folder, "Chosen.pdf")
  const calls = []
  const ready = Promise.withResolvers()
  const allow = Promise.withResolvers()

  const pending = copy({
    path,
    async verify() {
      calls.push("verify")
      if (calls.length !== 3) return true
      ready.resolve()
      return allow.promise
    },
    async download(id, preview, signal) {
      calls.push([id, preview, signal.aborted])
      const result = response(stream(bytes.subarray(0, 2), bytes.subarray(2)))
      result.headers.set("content-disposition", "inline; filename*=UTF-8''Caf%C3%A9%20notes.pdf")
      return result
    }
  })

  await ready.promise
  assert.deepEqual(calls, ["verify", ["file-1", false, false], "verify"])
  await assert.rejects(lstat(path), { code: "ENOENT" })
  const [partial] = await readdir(folder)
  assert.deepEqual(await readFile(join(folder, partial)), bytes)
  allow.resolve(true)
  const result = await pending
  assert.equal(result.path, path)
  await Promise.all([result.dispose(), result.dispose()])
  assert.deepEqual(await readFile(path), bytes)
  assert.deepEqual(await readdir(folder), ["Chosen.pdf"])
  const info = await lstat(path)
  assert.equal(info.nlink, 1)
  if (process.platform !== "win32") assert.equal(info.mode & 0o7777, 0o600)
})

test("Quick Look isolates simultaneous previews with the original filename and removes only its own entries", async (t) => {
  const root = await directory(t)
  const [first, second] = await Promise.all([copy(), copy()])
  const folder = dirname(first.path)
  assert.equal(dirname(folder), root)
  assert.match(basename(folder), /^codevisor-chat-.+/)
  assert.equal(basename(first.path), file.name)
  assert.notEqual(folder, dirname(second.path))
  if (process.platform !== "win32") {
    assert.equal((await lstat(folder)).mode & 0o7777, 0o700)
    assert.equal((await lstat(first.path)).mode & 0o7777, 0o600)
  }

  await Promise.all([first.dispose(), first.dispose()])
  await assert.rejects(lstat(folder), { code: "ENOENT" })
  assert.deepEqual(await readFile(second.path), bytes)
  const other = join(dirname(second.path), "unrelated")
  await writeFile(other, "keep")
  await second.dispose()
  assert.equal(await readFile(other, "utf8"), "keep")
  await assert.rejects(lstat(second.path), { code: "ENOENT" })
})

test("disposal refuses replacement files and directories even at the same path", async (t) => {
  const root = await directory(t)
  const first = await copy()
  await rename(first.path, join(root, "moved"))
  await writeFile(first.path, "replacement")
  await first.dispose()
  assert.equal(await readFile(first.path, "utf8"), "replacement")

  const second = await copy()
  const folder = dirname(second.path)
  const moved = join(root, "moved-folder")
  await rename(folder, moved)
  await mkdir(folder)
  await rename(join(moved, file.name), second.path)
  await second.dispose()
  assert.deepEqual(await readFile(second.path), bytes)
})

test("arbitrary MIME types and extensionless originals stream without whole-body reads", async (t) => {
  const root = await directory(t)
  const data = Buffer.alloc(5 * 1024 * 1024, 42)
  const source = {
    ...file,
    name: "Instructions",
    mimeType: "application/vnd.custom+data",
    sizeBytes: data.length
  }
  const path = join(root, "Notes")
  const result = await copy({ path, file: source, download: async () => response(data, source) })
  assert.deepEqual(await readFile(result.path), data)

  const empty = { ...source, sizeBytes: 0 }
  const preview = await copy({ file: empty, download: async () => response(stream(), empty) })
  assert.equal((await lstat(preview.path)).size, 0)
  await preview.dispose()
})

test("unsafe names, invalid identities and out-of-range sizes fail before download", async (t) => {
  const root = await directory(t)
  const download = t.mock.fn(async () => response())
  for (const name of [
    "",
    ".hidden",
    "..",
    "../a.pdf",
    "a/b.pdf",
    "a\\b.pdf",
    "a:b.pdf",
    "a.\u202epdf",
    "a\u200b.pdf",
    " a.pdf",
    "a.pdf ",
    "a.",
    "a\0.pdf",
    "<codevisor-tag>.pdf"
  ]) {
    await assert.rejects(copy({ file: { ...file, name }, download }), denied)
  }
  for (const fields of [
    { fileId: "a/b" },
    { kind: "image" },
    { mimeType: "bad" },
    { mimeType: "text/plain; charset=utf-8" },
    { sizeBytes: -1 },
    { sizeBytes: 0.5 },
    { sizeBytes: limit + 1 },
    { sizeBytes: "1" }
  ]) {
    await assert.rejects(copy({ file: { ...file, ...fields }, download }), denied)
  }
  assert.equal(download.mock.callCount(), 0)
  assert.deepEqual(await readdir(root), [])
})

test("Save As rejects path aliases, hidden components, traversal and changed suffixes before download", async (t) => {
  const root = await directory(t)
  await mkdir(join(root, ".hidden"))
  await symlink(root, join(root, "alias"), process.platform === "win32" ? "junction" : "dir")
  await writeFile(join(root, "existing.pdf"), "keep")
  const download = t.mock.fn(async () => response())
  for (const path of [
    null,
    "relative.pdf",
    root + "//a.pdf",
    root + "/./a.pdf",
    root + "/alias/../a.pdf",
    root + "/alias/a.pdf",
    root + "/.hidden/a.pdf",
    root + "/.hidden.pdf",
    root + "/a.txt",
    root + "/a.pdf.exe",
    root + "/existing.pdf"
  ]) {
    await assert.rejects(copy({ path, download }), denied)
  }
  assert.equal(download.mock.callCount(), 0)
  assert.equal(await readFile(join(root, "existing.pdf"), "utf8"), "keep")
})

test("invalid response status, redirects and mismatched headers cancel unread bodies", async (t) => {
  const root = await directory(t)
  for (const [key, value] of [
    ["status", 206],
    ["status", 302],
    ["redirected", true],
    ["content-length", null],
    ["content-length", "0" + bytes.length],
    ["content-length", String(bytes.length + 1)],
    ["content-type", null],
    ["content-type", "application/octet-stream"],
    ["content-range", "bytes 0-1/2"],
    ["content-encoding", "identity"],
    ["transfer-encoding", "chunked"],
    ["content-disposition", "inline; filename*=UTF-8''other.pdf"]
  ]) {
    const source = stalled()
    const result = response(source.body, file, key === "status" ? value : 200)
    if (key === "redirected") Object.defineProperty(result, key, { value })
    else if (value === null) result.headers.delete(key)
    else if (key !== "status") result.headers.set(key, value)
    await assert.rejects(copy({ download: async () => result }), denied)
    await source.cancelled
    assert.equal(source.body.locked, false)
  }
  const used = response()
  await used.arrayBuffer()
  for (const result of [used, response(null)]) {
    await assert.rejects(copy({ download: async () => result }), denied)
  }
  assert.deepEqual(await readdir(root), [])
})

test("short, excessive, non-byte and empty chunks cannot be published", async (t) => {
  const root = await directory(t)
  for (const body of [
    stream(bytes.subarray(0, 5), "invalid"),
    stream(bytes.subarray(0, 6)),
    stream(bytes, bytes),
    stream("bad"),
    stream(Buffer.alloc(0)),
    stream(Buffer.concat([bytes, bytes]))
  ]) {
    await assert.rejects(copy({ download: async () => response(body) }), denied)
  }
  const large = { ...file, sizeBytes: limit }
  const source = stalled(Buffer.alloc(5 * 1024 * 1024, "%PDF-"))
  await assert.rejects(
    copy({ file: large, download: async () => response(source.body, large) }),
    denied
  )
  await source.cancelled
  assert.deepEqual(await readdir(root), [])
})

test("either a PDF suffix or MIME claim requires the complete signature at byte zero", async (t) => {
  const root = await directory(t)
  for (const changes of [
    { name: "a.bin" },
    { name: "a.PDF", mimeType: "application/octet-stream" }
  ]) {
    for (const data of [Buffer.from("%PDF"), Buffer.from(" %PDF-"), Buffer.from("%PDa-")]) {
      const source = { ...file, ...changes, sizeBytes: data.length }
      await assert.rejects(
        copy({ file: source, download: async () => response(data, source) }),
        denied
      )
    }
  }
  assert.deepEqual(await readdir(root), [])
})

test("stale or failed authorization at either boundary prevents publication and hides errors", async (t) => {
  const root = await directory(t)
  for (const boundary of [1, 2]) {
    for (const throws of [true, false]) {
      let checks = 0
      let transfer
      await assert.rejects(
        copy({
          async verify() {
            if (++checks !== boundary) return true
            if (throws) throw new Error(file.name)
            return false
          },
          async download(id, preview, signal) {
            transfer = signal
            return response()
          }
        }),
        denied
      )
      assert.equal(checks, boundary)
      assert.equal(transfer?.aborted, boundary === 2 ? true : undefined)
      assert.deepEqual(await readdir(root), [])
    }
  }
  await assert.rejects(copy({ verify: undefined }), denied)
  assert.deepEqual(await readdir(root), [])
})

test("a competing destination or substituted staging file survives failed publication", async (t) => {
  const root = await directory(t)
  const path = join(root, "copy.pdf")
  for (const replace of [false, true]) {
    let checks = 0
    let other = path
    await assert.rejects(
      copy({
        path,
        async verify() {
          if (++checks !== 2) return
          if (replace) {
            const [partial] = await readdir(root)
            other = join(root, partial)
            await rename(other, join(root, "moved"))
          }
          await writeFile(other, "keep")
        }
      }),
      denied
    )
    assert.equal(await readFile(other, "utf8"), "keep")
    if (!replace) await rm(path)
  }
  await assert.rejects(lstat(path), { code: "ENOENT" })
})

test("abort while awaiting EOF releases the stream and cleans the private directory", async (t) => {
  const root = await directory(t)
  const controller = new AbortController()
  const source = stalled(bytes)
  const pending = assert.rejects(
    copy({
      signal: controller.signal,
      download: async () => response(source.body)
    }),
    denied
  )
  await source.waiting
  controller.abort()
  await pending
  await source.cancelled
  assert.equal(source.body.locked, false)
  assert.deepEqual(await readdir(root), [])
})

test("a stalled download times out even when it ignores cancellation and its late body is discarded", async (t) => {
  const root = await directory(t)
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const requested = Promise.withResolvers()
  const late = Promise.withResolvers()
  const pending = assert.rejects(
    copy({
      download(id, preview, signal) {
        requested.resolve(signal)
        return late.promise
      }
    }),
    denied
  )
  const signal = await requested.promise
  t.mock.timers.tick(29_999)
  assert.equal(signal.aborted, false)
  t.mock.timers.tick(1)
  await pending
  assert.equal(signal.aborted, true)
  const source = stalled()
  late.resolve(response(source.body))
  await source.cancelled
  assert.deepEqual(await readdir(root), [])
})

test("body inactivity cancels a partial download and releases the reader", async (t) => {
  const root = await directory(t)
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const source = stalled(bytes.subarray(0, 1))
  const pending = assert.rejects(copy({ download: async () => response(source.body) }), denied)
  await source.waiting
  t.mock.timers.tick(30_000)
  await pending
  await source.cancelled
  assert.equal(source.body.locked, false)
  assert.deepEqual(await readdir(root), [])
})

test("aborting during final authorization prevents a late success from publishing", async (t) => {
  const root = await directory(t)
  const controller = new AbortController()
  const checking = Promise.withResolvers()
  const late = Promise.withResolvers()
  let checks = 0
  const pending = assert.rejects(
    copy({
      signal: controller.signal,
      async verify() {
        if (++checks !== 2) return true
        checking.resolve()
        return late.promise
      }
    }),
    denied
  )
  await checking.promise
  controller.abort()
  await pending
  late.resolve(true)
  assert.deepEqual(await readdir(root), [])
})

test("each successful read renews the inactivity timeout", async (t) => {
  const root = await directory(t)
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const chunks = [bytes.subarray(0, 1), bytes.subarray(1)]
  const body = new ReadableStream(
    {
      pull(controller) {
        t.mock.timers.tick(25_000)
        controller.enqueue(chunks.shift())
        if (!chunks.length) controller.close()
      }
    },
    { highWaterMark: 0 }
  )
  const path = join(root, "slow.pdf")
  await copy({ path, download: async () => response(body) })
  assert.deepEqual(await readFile(path), bytes)
})

test(
  "Quick Look will not publish into a directory that lost its privacy",
  { skip: process.platform === "win32" },
  async (t) => {
    const root = await directory(t)
    let checks = 0
    async function verify() {
      if (++checks !== 2) return
      const [folder] = await readdir(root)
      await chmod(join(root, folder), 0o755)
    }

    await assert.rejects(copy({ verify }), denied)
    assert.equal(checks, 2)
    assert.deepEqual(await readdir(root), [])
  }
)
