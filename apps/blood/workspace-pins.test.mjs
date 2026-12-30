import assert from "node:assert/strict"
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"

import { localProfile } from "./local-profile.mjs"
import { workspacePins } from "./workspace-pins.mjs"

const first = { key: "0123456789abcdef".repeat(4), pinned: false }
const second = { key: "b".repeat(64), pinned: true }
const third = { key: "c".repeat(64), pinned: true }
const maxBytes = 64 * 1024

function fixture(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "blood-pins-")))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, "checkout")
  mkdirSync(repo)
  const directory = join(repo, "tmp", "blood", "profile")
  const path = join(directory, "workspace-pins.json")
  const store = workspacePins(repo)

  function seed(contents) {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    writeFileSync(path, contents, { mode: 0o600 })
  }

  function rejectStorage(error) {
    assert.throws(() => store.load(), error)
    assert.throws(() => store.set(first), error)
  }

  function rejectContents(contents, error) {
    seed(contents)
    rejectStorage(error)
    assert.deepEqual(readFileSync(path), Buffer.from(contents))
  }

  return { root, repo, directory, path, store, seed, rejectStorage, rejectContents }
}

test("an absent profile stays absent until an explicit unpin creates a private file", (t) => {
  const { repo, directory, path, store } = fixture(t)
  assert.deepEqual(store.load(), [])
  assert.deepEqual(readdirSync(repo), [])

  assert.deepEqual(store.set({ ...first, title: "Display only" }), [first])
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { pins: [first] })
  assert.deepEqual(workspacePins(repo).load(), [first])
  assert.deepEqual(readdirSync(directory), ["workspace-pins.json"])
  if (process.platform !== "win32") {
    assert.equal(statSync(directory).mode & 0o777, 0o700)
    assert.equal(statSync(path).mode & 0o777, 0o600)
  }
})

test("clients see changes in order and no-ops leave the file alone", (t) => {
  const { repo, path, store } = fixture(t)
  const other = workspacePins(repo)
  store.set(first)
  assert.deepEqual(other.set(second), [first, second])
  assert.deepEqual(store.set(third), [first, second, third])

  const before = statSync(path, { bigint: true })
  assert.deepEqual(other.set(first), [first, second, third])
  assert.equal(statSync(path, { bigint: true }).ino, before.ino)

  const unpinned = { ...second, pinned: false }
  assert.deepEqual(store.set(unpinned), [first, third, unpinned])
  assert.notEqual(statSync(path, { bigint: true }).ino, before.ino)
  assert.deepEqual(other.load(), [first, third, unpinned])
  assert.deepEqual(other.set(second), [first, third, second])
})

test("updates preserve unknown profile and pin fields without exposing them", (t) => {
  const { store, seed, path } = fixture(t)
  const saved = { ...first, label: 'Keep "this": C:\\Projects' }
  const untouched = { ...second, options: { compact: true } }
  const source = '{"revision":9007199254740993,"pins":' + JSON.stringify([saved, untouched]) + "}"
  seed(source)
  assert.deepEqual(store.load(), [first, second])
  assert.deepEqual(store.set(first), [first, second])
  assert.equal(readFileSync(path, "utf8"), source)

  const pinned = { ...first, pinned: true }
  assert.deepEqual(store.set({ ...pinned, label: "Ignored" }), [second, pinned])
  const updated = readFileSync(path, "utf8")
  assert.match(updated, /"revision":9007199254740993/)
  assert.deepEqual(JSON.parse(updated).pins, [untouched, { ...saved, pinned: true }])
})

test("only an exact lowercase hex digest and a boolean can create an override", (t) => {
  const { store, repo } = fixture(t)
  const { key } = first
  const invalidKeys = [
    undefined,
    null,
    [key],
    key.slice(1),
    key + "0",
    key.toUpperCase(),
    "g" + key.slice(1),
    key + "\n",
    " " + key
  ]
  for (const invalid of invalidKeys)
    assert.throws(() => store.set({ key: invalid, pinned: true }), /pin key/)
  for (const pinned of [undefined, null, 0, 1, "false"])
    assert.throws(() => store.set({ key, pinned }), /boolean/)
  assert.throws(() => store.set(null), /Invalid workspace pin/)
  assert.deepEqual(readdirSync(repo), [])
})

test("malformed or ambiguous profiles block reads and writes without losing bytes", (t) => {
  const { rejectContents } = fixture(t)
  const badUtf8 = Buffer.concat([Buffer.from('{"note":"'), Buffer.from([255]), Buffer.from('"}')])
  rejectContents(badUtf8, TypeError)
  rejectContents("{", SyntaxError)
  rejectContents('{"pins":[],"\\u0070ins":[]}', /Duplicate/)
  for (const profile of ["null", "[]", "2"]) rejectContents(profile, /Invalid/)

  for (const pins of [null, {}, [first, null], [first, { ...second, key: "invalid" }]])
    rejectContents(JSON.stringify({ pins }), /Invalid/)
  for (const pinned of [undefined, 0, "true"])
    rejectContents(JSON.stringify({ pins: [first, { ...second, pinned }] }), /boolean/)

  const duplicate = { ...first, pinned: true }
  rejectContents(JSON.stringify({ pins: [first, duplicate] }), /Duplicate workspace pin/)
})

test("invalid pin ranks cannot be silently dropped by a legacy toggle", (t) => {
  const { rejectContents } = fixture(t)
  for (const order of [null, {}, [null], ["id"], [first.key.toUpperCase()]])
    rejectContents(JSON.stringify({ pins: [second], order }), /Invalid workspace pin order/)
  rejectContents(JSON.stringify({ order: [first.key, first.key] }), /Duplicate/)
  const order = Array.from({ length: 513 }, (_, index) => index.toString(16).padStart(64, "0"))
  rejectContents(JSON.stringify({ order }), /Too many/)
})

test("512 overrides fit and can be changed without evicting another workspace", (t) => {
  const { store, seed, rejectContents } = fixture(t)
  const pins = Array.from({ length: 512 }, (_, i) => ({
    key: i.toString(16).padStart(64, "0"),
    pinned: false
  }))
  seed(JSON.stringify({ pins: pins.slice(0, -1) }))
  assert.deepEqual(store.set(pins.at(-1)), pins)
  assert.throws(() => store.set(first), /Too many/)
  assert.deepEqual(store.load(), pins)

  const changed = { ...pins[0], pinned: true }
  assert.deepEqual(store.set(changed), [...pins.slice(1), changed])
  rejectContents(JSON.stringify({ pins: [...pins, first] }), /Too many/)
})

test("the 64 KiB limit applies to UTF-8 bytes both on disk and after an update", (t) => {
  const { store, path, seed, rejectContents } = fixture(t)
  const source = JSON.stringify({ pins: [first], note: "界" })
  const full = source.replace("界", "界" + "x".repeat(maxBytes - Buffer.byteLength(source)))
  seed(full)
  assert.deepEqual(store.load(), [first])

  const pinned = { ...first, pinned: true }
  assert.deepEqual(store.set(pinned), [pinned])
  const saved = readFileSync(path)
  assert.equal(saved.length, maxBytes)
  assert.throws(() => store.set(first), /too large/)
  assert.deepEqual(readFileSync(path), saved)
  rejectContents(full + " ", /too large/)
})

test("stale saves reject a new file or a same-size replacement and clean up", (t) => {
  const { store, repo, directory } = fixture(t)
  const readProfile = localProfile(repo, "workspace-pins")
  const missing = readProfile()
  missing.profile.pins = [third]
  store.set(first)
  assert.throws(missing.save, /profile changed/)

  const stale = readProfile()
  stale.profile.pins.push(third)
  const current = readProfile()
  const replacement = { ...second, pinned: false }
  current.profile.pins = [replacement]
  current.save()
  assert.throws(stale.save, /profile changed/)
  assert.deepEqual(store.load(), [replacement])
  assert.deepEqual(readdirSync(directory), ["workspace-pins.json"])
})

test("order writes keep unknown fields and cannot overwrite a newer local profile", (t) => {
  const { store, path, seed } = fixture(t)
  const saved = { ...first, label: "keep" }
  seed('{"version":9007199254740993,"pins":' + JSON.stringify([saved, second]) + "}")
  const stale = store.snapshot()
  const change = { pin: { ...first, pinned: true }, order: [second.key, first.key] }
  const receipt = store.snapshot().commit(change, (verify) => verify())
  assert.deepEqual(receipt, { pins: [second, change.pin], order: change.order })
  const updated = readFileSync(path, "utf8")
  assert.match(updated, /"version":9007199254740993/)
  assert.deepEqual(JSON.parse(updated).pins, [second, { ...saved, pinned: true }])
  assert.throws(() => stale.commit({ order: [second.key] }, assert.fail), /profile changed/)
  assert.equal(readFileSync(path, "utf8"), updated)
})

test("adding ranks past the profile byte limit leaves no partial membership change", (t) => {
  const { store, seed, path } = fixture(t)
  const base = JSON.stringify({ pins: [first], note: "" })
  const full = base.replace('""', '"' + "x".repeat(maxBytes - base.length - 1) + '"')
  seed(full)
  const change = { pin: { ...first, pinned: true }, order: [first.key] }
  assert.throws(() => store.snapshot().commit(change, assert.fail), /too large/)
  assert.equal(readFileSync(path, "utf8"), full)
})

test("a replaced worktree cannot supply or receive overrides", (t) => {
  const { repo, root, rejectStorage } = fixture(t)
  renameSync(repo, join(root, "original"))
  mkdirSync(repo)
  rejectStorage(/worktree changed/)
  assert.deepEqual(readdirSync(repo), [])
})

test("redirecting the profile directory cannot redirect workspace pins", (t) => {
  const { root, directory, rejectStorage } = fixture(t)
  const target = join(root, "outside")
  mkdirSync(target)
  mkdirSync(dirname(directory), { recursive: true })
  symlinkSync(target, directory, process.platform === "win32" ? "junction" : "dir")
  rejectStorage(/profile directory/)
  assert.deepEqual(readdirSync(target), [])
})

test("linked workspace pin files are refused even when their contents are valid", (t) => {
  const { root, directory, path, rejectStorage } = fixture(t)
  const target = join(root, "outside.json")
  const contents = JSON.stringify({ pins: [second] })
  mkdirSync(directory, { recursive: true })
  writeFileSync(target, contents)
  for (const link of [linkSync, symlinkSync]) {
    link(target, path)
    rejectStorage(/Unsafe/)
    assert.equal(readFileSync(target, "utf8"), contents)
    rmSync(path)
  }
})
