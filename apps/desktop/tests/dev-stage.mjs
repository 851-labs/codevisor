import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { test } from "node:test"

import { alpha, developmentBundle } from "../dev-bundle.mjs"
import { stageMacApp } from "../dev-stage.mjs"

function build(t) {
  const root = mkdtempSync(join(tmpdir(), "Rust desktop staging "))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const products = join(root, ".artifacts")
  const binary = join(root, "codevisor-desktop")
  const bundle = developmentBundle(root, join(root, "one"), "http://localhost:4000")
  const prepare = (identity = bundle) => stageMacApp(products, binary, identity)
  const contents = join(products, bundle.name + ".app", "Contents")
  const plist = join(contents, "Info.plist")
  const icon = join(contents, "Resources", "AppIcon.icns")
  const launch = join(products, bundle.identifier + ".json")
  writeFileSync(binary, Buffer.alloc(1048577, 123), { mode: 0o755 })
  const app = prepare()
  return { root, binary, app, plist, icon, launch, contents, bundle, prepare }
}

function record(file) {
  const { ino, ctimeNs } = lstatSync(file, { bigint: true })
  return [ino, ctimeNs]
}

test("a repeated development launch preserves identical resources, executable and metadata", (t) => {
  const { app, launch, plist, icon, prepare } = build(t)
  const files = [app, launch, plist, icon]
  const before = files.map(record)
  assert.equal(prepare(), app)
  assert.deepEqual(files.map(record), before)
})

test("a same-size rebuild or a modified staged binary refreshes the app, not its resources", (t) => {
  const { binary, app, plist, prepare } = build(t)
  const before = record(plist)
  const bytes = readFileSync(binary)
  bytes[bytes.length - 1] = 0
  writeFileSync(binary, bytes)
  prepare()
  assert.ok(readFileSync(app).equals(bytes))
  writeFileSync(app, Buffer.alloc(bytes.length, 123))
  prepare()
  assert.ok(readFileSync(app).equals(bytes))
  assert.deepEqual(record(plist), before)
})

test("a changed Cloud setting and a stale resource refresh without replacing a good binary", (t) => {
  const { app, launch, icon, plist, prepare, bundle, root } = build(t)
  const before = record(app)
  const expectedIcon = readFileSync(icon)
  writeFileSync(icon, Buffer.alloc(expectedIcon.length))
  writeFileSync(plist, "truncated")
  const next = developmentBundle(root, bundle.launch.profile, "http://localhost:4123")
  prepare(next)
  assert.equal(readFileSync(launch, "utf8"), JSON.stringify(next.launch))
  assert.ok(readFileSync(icon).equals(expectedIcon))
  assert.ok(readFileSync(plist, "utf8").includes(bundle.identifier))
  assert.deepEqual(record(app), before)
  assert.notEqual(prepare(developmentBundle(root, join(root, "two"))), app)
  assert.equal(readFileSync(launch, "utf8"), JSON.stringify(next.launch))
})

test(
  "a linked or non-executable output cannot stand in for a staged application",
  { skip: process.platform === "win32" },
  (t) => {
    const { app, binary, prepare } = build(t)
    chmodSync(app, 0o644)
    prepare()
    assert.ok(lstatSync(app).mode & 0o100)
    for (const link of [linkSync, symlinkSync]) {
      unlinkSync(app)
      link(binary, app)
      prepare()
      assert.equal(lstatSync(app).isFile(), true)
      assert.notEqual(lstatSync(app).ino, lstatSync(binary).ino)
    }
  }
)

test(
  "a redirected resources directory cannot modify unrelated files",
  { skip: process.platform === "win32" },
  (t) => {
    const { root, contents, prepare } = build(t)
    const source = join(contents, "Resources")
    const other = join(root, "other")
    mkdirSync(other)
    const protectedFile = join(other, "AppIcon.icns")
    writeFileSync(protectedFile, "untouched")
    rmSync(source, { recursive: true })
    symlinkSync(other, source)
    assert.throws(() => prepare(), /directory/)
    assert.equal(readFileSync(protectedFile, "utf8"), "untouched")
  }
)

test("a failed launch settings commit does not publish a new executable or leave a spare copy", (t) => {
  const { app, binary, launch, prepare } = build(t)
  const original = record(app)
  writeFileSync(binary, "updated")
  unlinkSync(launch)
  mkdirSync(launch)
  assert.throws(() => prepare())
  assert.deepEqual(record(app), original)
  assert.deepEqual(readdirSync(dirname(app)), [basename(app)])
  assert.deepEqual(
    readdirSync(dirname(launch)).filter((item) => item.startsWith(basename(launch))),
    [basename(launch)]
  )
})

test("the explicit Alpha bundle always restages rather than reusing development files", (t) => {
  const { app, prepare } = build(t)
  const first = prepare(alpha)
  const original = record(first)
  assert.notEqual(first, app)
  assert.equal(prepare(alpha), first)
  assert.notDeepEqual(record(first), original)
})

test(
  "the macOS worktree app uses its profile identity and reuses only a verified build",
  {
    skip: process.platform !== "darwin"
  },
  (t) => {
    const { root, binary, contents, app, bundle, launch } = build(t)
    const target = dirname(contents)
    const compile = (value) =>
      execFileSync("/usr/bin/cc", ["-x", "c", "-", "-o", binary], {
        input: "int main(void) { return " + value + "; }"
      })
    const prepare = (identity = bundle) =>
      stageMacApp(join(root, ".artifacts"), binary, identity, { sign: true })
    const verify = () =>
      execFileSync(
        "/usr/bin/codesign",
        ["--verify", "--strict", "-R", '=identifier "' + bundle.identifier + '"', target],
        { stdio: "pipe" }
      )
    compile(0)
    const original = readFileSync(binary)
    assert.equal(prepare(), app)
    verify()
    assert.deepEqual(readFileSync(binary), original)
    const first = record(app)
    const changed = developmentBundle(root, bundle.launch.profile, "http://localhost:4312")
    prepare(changed)
    assert.deepEqual(record(app), first)
    assert.deepEqual(JSON.parse(readFileSync(launch)), changed.launch)
    compile(1)
    prepare()
    verify()
    assert.notDeepEqual(record(app), first)
    const second = record(app)
    writeFileSync(app, original)
    prepare()
    verify()
    assert.notDeepEqual(record(app), second)
    assert.throws(() => prepare(alpha))
    const current = record(app)
    const artifacts = dirname(launch)
    compile(2)
    unlinkSync(launch)
    mkdirSync(launch)
    assert.throws(() => prepare())
    assert.deepEqual(record(app), current)
    verify()
    assert.ok(!readdirSync(artifacts).some((item) => item.startsWith(".sign-")))
  }
)

test(
  "signing never follows a redirected signature directory",
  { skip: process.platform !== "darwin" },
  (t) => {
    const { root, binary, contents, bundle } = build(t)
    const external = join(root, "other")
    mkdirSync(external)
    symlinkSync(external, join(contents, "_CodeSignature"))
    assert.throws(
      () => stageMacApp(join(root, ".artifacts"), binary, bundle, { sign: true }),
      /directory/
    )
    assert.deepEqual(readdirSync(external), [])
  }
)
