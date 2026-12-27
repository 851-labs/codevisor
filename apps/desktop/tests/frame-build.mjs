import assert from "node:assert/strict"
import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { frameBinary } from "../dev-frame.mjs"

const mac = { skip: process.platform !== "darwin" }

function build(t) {
  const directory = mkdtempSync(join(tmpdir(), "ui-build-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const binary = join(directory, "app")
  const install =
    (bytes, mode = 0o755) =>
    () => {
      const fresh = binary + ".new"
      writeFileSync(fresh, bytes)
      chmodSync(fresh, mode)
      utimesSync(fresh, 1000, 1000)
      renameSync(fresh, binary)
    }
  const compile = (bytes, mode) => frameBinary(binary, install(bytes, mode))
  return { binary, compile }
}

function identity(path) {
  const { dev, ino, ctimeNs } = lstatSync(path, { bigint: true })
  return [dev, ino, ctimeNs]
}

test("a fresh macOS Cargo copy keeps the build identity used for signing", mac, (t) => {
  const { binary, compile } = build(t)
  const renderer = compile("build")
  const initial = identity(renderer)
  assert.notEqual(initial[1], identity(binary)[1])
  const cargo = identity(binary)
  assert.equal(compile("build"), renderer)
  assert.notDeepEqual(identity(binary), cargo)
  assert.deepEqual(identity(renderer), initial)
  writeFileSync(binary, "other")
  assert.equal(readFileSync(frameBinary(binary), "utf8"), "build")
})

test("the macOS renderer checks the entire build and its mode before reuse", mac, (t) => {
  const { compile } = build(t)
  const bytes = Buffer.alloc(1024 * 1024 + 13)
  const renderer = compile(bytes)
  const first = identity(renderer)
  bytes[bytes.length - 1] = 42
  assert.equal(compile(bytes), renderer)
  assert.notDeepEqual(identity(renderer), first)
  assert.deepEqual(readFileSync(renderer), bytes)
  compile(bytes, 0o700)
  assert.equal(lstatSync(renderer).mode & 0o777, 0o700)
})

test("a redirected renderer is replaced even when it points at the new build", mac, (t) => {
  const { binary, compile } = build(t)
  const renderer = compile("original")
  rmSync(renderer)
  symlinkSync(binary, renderer)
  assert.equal(compile("new build"), renderer)
  assert.ok(lstatSync(renderer).isFile())
  assert.equal(readFileSync(renderer, "utf8"), "new build")
})

test(
  "an existing hard link does not need a pending renderer",
  {
    skip: !["darwin", "linux"].includes(process.platform)
  },
  (t) => {
    const { binary, compile } = build(t)
    const renderer = compile("build")
    rmSync(renderer)
    linkSync(binary, renderer)
    const pending = renderer + "-" + process.pid
    writeFileSync(pending, "reserved")
    const before = identity(renderer)
    assert.equal(
      frameBinary(binary, () => {}),
      renderer
    )
    assert.deepEqual(identity(renderer), before)
    assert.equal(readFileSync(pending, "utf8"), "reserved")
  }
)
