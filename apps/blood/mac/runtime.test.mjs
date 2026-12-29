import assert from "node:assert/strict"
import childProcess from "node:child_process"
import { Hash, hash } from "node:crypto"
import fs from "node:fs/promises"
import { join, resolve } from "node:path"
import { test } from "node:test"

import { installRuntime } from "./runtime.mjs"

const root = resolve("Blood build")
const distribution = "node-v26.15.1-darwin-arm64"
const sdk = join(root, distribution)
const node = join(sdk, "bin", "node")
const headers = join(sdk, "include", "node")
const license = join(sdk, "LICENSE")
const names = ["node_api.h", "node_api_types.h", "js_native_api.h", "js_native_api_types.h"]
const directory = { isDirectory: () => true, mode: 0o700 }
const regular = { isFile: () => true, mode: 0o644, nlink: 1, size: 42 }
const link = { isDirectory: () => false, isFile: () => false }

function response(...parts) {
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const part of parts) controller.enqueue(Buffer.from(part))
        controller.close()
      }
    })
  )
}

function fixture(t) {
  const files = new Map([
    [root, directory],
    [sdk, directory],
    [join(sdk, "bin"), directory],
    [join(sdk, "include"), directory],
    [headers, directory],
    [node, { ...regular, mode: 0o755 }],
    [license, regular],
    ...names.map((name) => [join(headers, name), regular])
  ])
  const archive = {
    fd: 42,
    write: t.mock.fn((chunk) => ({ bytesWritten: chunk.byteLength })),
    close: t.mock.fn()
  }
  const request = t.mock.method(globalThis, "fetch", async () => response("synthetic", " archive"))
  const run = t.mock.method(childProcess, "execFileSync", () => {})
  t.mock.method(fs, "lstat", (path) => {
    if (!files.has(path)) throw new Error(`Missing file: ${path}`)
    return files.get(path)
  })
  t.mock.method(fs, "access", () => {})
  t.mock.method(fs, "readdir", () => [])
  t.mock.method(fs, "open", () => archive)
  t.mock.method(fs, "unlink", () => {})
  t.mock.method(fs, "mkdir", () => {})
  t.mock.method(fs, "rm", () => {})
  return { archive, files, request, run }
}

function verifiedFixture(t) {
  const synthetic = hash("sha256", "synthetic archive")
  const pinned = "6c0bb15defe2f5ce840456c1fbb47a9e53a5783ae6a6da0014b73bb81f0d2d20"
  const digest = Object.getOwnPropertyDescriptor(Hash.prototype, "digest").value
  t.mock.method(Hash.prototype, "digest", function (encoding) {
    const actual = digest.call(this, encoding)
    return actual === synthetic ? pinned : actual
  })
  return fixture(t)
}

test("the pinned Mac archive supplies only Node, the Node-API headers and license", async (t) => {
  const { archive, request, run } = verifiedFixture(t)
  assert.deepEqual(await installRuntime(root), { node, headers, license })

  const [url, options] = request.mock.calls[0].arguments
  assert.equal(url, "https://nodejs.org/dist/v26.15.1/node-v26.15.1-darwin-arm64.tar.xz")
  assert.equal(options.redirect, "error")
  assert.equal(options.credentials, "omit")
  assert.ok(options.signal instanceof AbortSignal)

  const path = join(root, distribution + ".tar.xz")
  assert.deepEqual(fs.open.mock.calls[0].arguments, [path, "wx+", 0o600])
  assert.deepEqual(fs.unlink.mock.calls[0].arguments, [path])
  const input = Buffer.alloc(Buffer.byteLength("synthetic archive"))
  for (const call of archive.write.mock.calls) {
    const [chunk, { position }] = call.arguments
    assert.ok(Number.isInteger(position))
    input.set(chunk, position)
  }
  assert.equal(input.toString(), "synthetic archive")
  assert.equal(archive.close.mock.callCount(), 1)

  assert.equal(run.mock.callCount(), 1)
  const [tool, args, { cwd, env, stdio }] = run.mock.calls[0].arguments
  assert.equal(tool, "/usr/bin/tar")
  assert.equal(cwd, sdk)
  assert.deepEqual(env, {})
  assert.equal(stdio[0], archive.fd)
  const members = ["bin/node", "LICENSE", ...names.map((name) => "include/node/" + name)]
  const selected = args.slice(args.indexOf("--") + 1)
  assert.deepEqual(selected.toSorted(), members.map((name) => `${distribution}/${name}`).toSorted())
  assert.equal(fs.rm.mock.callCount(), 0)
})

test("an untrusted or occupied build root is left untouched before fetching", async (t) => {
  const { files, request } = fixture(t)
  files.set(root, link)
  await assert.rejects(installRuntime(root), /Unsafe Node SDK directory/)
  files.set(root, { ...directory, mode: 0o777 })
  await assert.rejects(installRuntime(root), /Unsafe Node SDK directory/)
  files.set(root, directory)
  fs.readdir.mock.mockImplementation(() => ["keep"])
  await assert.rejects(installRuntime(root), /empty Node SDK build directory/)
  assert.equal(request.mock.callCount(), 0)
  assert.equal(fs.open.mock.callCount(), 0)
  assert.equal(fs.rm.mock.callCount(), 0)
})

test("changed content never creates an SDK or reaches an extractor", async (t) => {
  const { archive, request, run } = verifiedFixture(t)
  request.mock.mockImplementation(async () => response("synthetic", " archivE"))
  await assert.rejects(installRuntime(root), /SHA-256 mismatch/)
  assert.equal(fs.mkdir.mock.callCount(), 0)
  assert.equal(run.mock.callCount(), 0)
  assert.equal(archive.close.mock.callCount(), 1)
})

test("a stream without a length stops before writing an oversized chunk", async (t) => {
  const { archive, request, run } = fixture(t)
  const cancel = t.mock.fn()
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(Buffer.from("x"))
      controller.enqueue(Buffer.alloc(30_760_312))
      controller.enqueue(Buffer.from("unread"))
      controller.close()
    },
    cancel
  })
  request.mock.mockImplementation(async () => new Response(body))
  await assert.rejects(installRuntime(root), /too large/)
  assert.equal(cancel.mock.callCount(), 1)
  assert.equal(archive.write.mock.callCount(), 1)
  assert.equal(archive.close.mock.callCount(), 1)
  assert.equal(run.mock.callCount(), 0)
})

test("failed, empty, misreported and interrupted downloads hide remote details", async (t) => {
  const { archive, request, run } = fixture(t)
  const denied = new Response("private", { status: 403, statusText: "private" })
  const oversized = new Response("private", { headers: { "content-length": "30760313" } })
  const interrupted = new Response(
    new ReadableStream({
      pull(controller) {
        controller.error(new Error("private"))
      }
    })
  )
  request.mock.mockImplementationOnce(async () => {
    throw new Error("private")
  })
  await assert.rejects(installRuntime(root), { message: "Node archive download failed" })

  for (const [result, message] of [
    [denied, "Node download failed (HTTP 403)"],
    [new Response(null), "Empty Node archive"],
    [response(), "Empty Node archive"],
    [oversized, "Unexpected Node archive length"],
    [interrupted, "Node archive download failed"]
  ]) {
    request.mock.mockImplementationOnce(async () => result)
    await assert.rejects(installRuntime(root), { message })
  }
  assert.equal(archive.write.mock.callCount(), 0)
  assert.equal(archive.close.mock.callCount(), request.mock.callCount())
  assert.equal(run.mock.callCount(), 0)
})

test("short writes cannot turn a valid download into an unverified tar input", async (t) => {
  const { archive, run } = verifiedFixture(t)
  archive.write.mock.mockImplementationOnce(() => ({ bytesWritten: 1 }))
  await assert.rejects(installRuntime(root), /Incomplete Node archive write/)
  assert.equal(archive.close.mock.callCount(), 1)
  assert.equal(run.mock.callCount(), 0)
})

test("an SDK created during the download is never overwritten or removed", async (t) => {
  const { archive, run } = verifiedFixture(t)
  fs.mkdir.mock.mockImplementation(() => {
    throw new Error("Already exists")
  })
  await assert.rejects(installRuntime(root), /Already exists/)
  assert.equal(run.mock.callCount(), 0)
  assert.equal(fs.rm.mock.callCount(), 0)
  assert.equal(archive.close.mock.callCount(), 1)
})

test("an extraction failure cleans only the newly created SDK", async (t) => {
  const { archive, run } = verifiedFixture(t)
  run.mock.mockImplementation(() => {
    throw new Error("tar failed")
  })
  await assert.rejects(installRuntime(root), /tar failed/)
  assert.deepEqual(fs.rm.mock.calls[0].arguments, [sdk, { recursive: true, force: true }])
  assert.equal(archive.close.mock.callCount(), 1)
})

test("every extracted path must be safe before the SDK can be used", async (t) => {
  const { files } = verifiedFixture(t)
  const invalid = [
    [sdk, link, /Unsafe Node SDK directory/],
    [join(sdk, "bin"), link, /Unsafe Node SDK directory/],
    [join(sdk, "include"), link, /Unsafe Node SDK directory/],
    [headers, link, /Unsafe Node SDK directory/],
    [node, link, /regular Node SDK file/],
    [node, regular, /Unsafe Node SDK permissions/],
    [node, { ...regular, mode: 0o4755 }, /Unsafe Node SDK permissions/],
    [license, { ...regular, size: 0 }, /regular Node SDK file/],
    [license, { ...regular, nlink: 2 }, /regular Node SDK file/],
    [license, { ...regular, mode: 0o666 }, /Unsafe Node SDK permissions/],
    [join(headers, "node_api.h"), { ...regular, mode: 0o755 }, /Unsafe Node SDK permissions/],
    ...names.map((name) => [join(headers, name), link, /regular Node SDK file/])
  ]
  for (const [path, entry, error] of invalid) {
    const original = files.get(path)
    files.set(path, entry)
    await assert.rejects(installRuntime(root), error)
    files.set(path, original)
  }
  assert.equal(fs.rm.mock.callCount(), invalid.length)
})

test("the build must be able to execute Node and read the headers and license", async (t) => {
  verifiedFixture(t)
  for (const [target, permission] of [
    [node, fs.constants.X_OK],
    [join(headers, "node_api.h"), fs.constants.R_OK],
    [license, fs.constants.R_OK]
  ]) {
    fs.access.mock.mockImplementation((path, mode) => {
      const denied = path === target && mode & permission
      if (denied) throw new Error("Permission denied")
    })
    await assert.rejects(installRuntime(root), /Permission denied/)
  }
})
