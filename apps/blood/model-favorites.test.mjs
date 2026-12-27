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

import { modelFavorites } from "./model-favorites.mjs"

const first = { harnessID: "Local_A-1", modelValue: "  Team/Model:α  " }
const second = { harnessID: "local_a-1", modelValue: first.modelValue }
const directoryLink = process.platform === "win32" ? "junction" : "dir"

function fixture(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "blood-favorites-")))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, "checkout")
  mkdirSync(repo)
  const directory = join(repo, "tmp", "blood", "profile")
  const path = join(directory, "model-picker.json")

  function seed(contents) {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    writeFileSync(path, contents, { mode: 0o600 })
  }

  return { root, repo, directory, path, seed, store: modelFavorites(repo) }
}

function rejectStorage(store, error) {
  assert.throws(() => store.load(), error)
  assert.throws(() => store.set({ ...second, favorite: true }), error)
}

test("reading or removing a missing favorite creates no worktree data", (t) => {
  const { repo, directory, store } = fixture(t)
  assert.deepEqual(store.load(), [])
  assert.deepEqual(store.set({ ...first, favorite: false }), [])
  assert.deepEqual(readdirSync(repo), [])

  mkdirSync(directory, { recursive: true, mode: 0o700 })
  assert.deepEqual(store.load(), [])
  assert.deepEqual(readdirSync(directory), [])
})

test("favorites use exact pairs and retain insertion order across clients", (t) => {
  const { root, repo, store } = fixture(t)
  const other = modelFavorites(repo)
  const trimmed = { ...first, modelValue: "Team/Model:α" }
  const lower = { ...first, modelValue: "  Team/model:α  " }
  assert.deepEqual(store.set({ ...first, favorite: true }), [first])
  assert.deepEqual(other.set({ ...second, favorite: true }), [first, second])
  store.set({ ...trimmed, favorite: true })
  const ordered = [first, second, trimmed, lower]
  assert.deepEqual(store.set({ ...lower, favorite: true }), ordered)
  assert.deepEqual(other.set({ ...first, favorite: true }), ordered)

  const remaining = [first, trimmed, lower]
  assert.deepEqual(store.set({ ...second, favorite: false }), remaining)
  assert.deepEqual(other.set({ ...second, favorite: false }), remaining)
  store.set({ ...second, favorite: true })
  assert.deepEqual(modelFavorites(repo).load(), [...remaining, second])

  const sibling = join(root, "another-checkout")
  mkdirSync(sibling)
  assert.deepEqual(modelFavorites(sibling).load(), [])
})

test("a change replaces the private file while a no-op leaves it alone", (t) => {
  const { store, directory, path } = fixture(t)
  store.set({ ...first, favorite: true, title: "Display only" })
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), {
    composer: { favoriteModels: [first] }
  })
  const before = statSync(path, { bigint: true })
  store.set({ ...first, favorite: true })
  assert.equal(statSync(path, { bigint: true }).ino, before.ino)
  assert.deepEqual(store.set({ ...first, favorite: false }), [])
  assert.deepEqual(store.load(), [])
  assert.notEqual(statSync(path, { bigint: true }).ino, before.ino)
  assert.deepEqual(readdirSync(directory), ["model-picker.json"])
  if (process.platform !== "win32") {
    assert.equal(statSync(directory).mode & 0o777, 0o700)
    assert.equal(statSync(path).mode & 0o777, 0o600)
  }
})

test("changes retain unrelated profile, composer and saved model fields", (t) => {
  const { store, seed, path } = fixture(t)
  const saved = { ...first, label: 'Keep "this": C:\\Models' }
  const composer = { layout: ["compact"], favoriteModels: [saved] }
  const source = '{"revision":9007199254740993,"composer":' + JSON.stringify(composer) + "}"
  seed(source)
  assert.deepEqual(store.load(), [first])
  assert.deepEqual(store.set({ ...second, favorite: false }), [first])
  assert.equal(readFileSync(path, "utf8"), source)
  assert.deepEqual(store.set({ ...second, favorite: true }), [first, second])
  const updated = readFileSync(path, "utf8")
  assert.match(updated, /9007199254740993/)
  assert.deepEqual(JSON.parse(updated).composer, { ...composer, favoriteModels: [saved, second] })

  for (const other of [{ theme: "dark" }, { composer: { layout: "wide" } }]) {
    seed(JSON.stringify(other))
    assert.deepEqual(store.load(), [])
    store.set({ ...first, favorite: true })
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), {
      ...other,
      composer: { ...other.composer, favoriteModels: [first] }
    })
  }
})

test("changes validate raw keys and require an explicit boolean", (t) => {
  const { store, path } = fixture(t)
  const longest = { harnessID: "H".repeat(128), modelValue: "🌱".repeat(128) }
  assert.deepEqual(store.set({ ...longest, favorite: true }), [longest])
  const original = readFileSync(path)
  for (const harnessID of [null, "", "has.dot", "with space", "H".repeat(129)])
    assert.throws(() => store.set({ ...first, harnessID, favorite: true }), /harness/)
  const invalidModels = [null, 5, "", "m\n", "a\0b", "a\u0085", "\ud800", longest.modelValue + "x"]
  for (const modelValue of invalidModels)
    assert.throws(() => store.set({ ...first, modelValue, favorite: false }), /model value/)
  for (const favorite of [null, undefined, 1, "false"])
    assert.throws(() => store.set({ ...longest, favorite }), /boolean/)
  assert.deepEqual(readFileSync(path), original)
})

test("corrupt or ambiguous storage blocks reads and writes without losing any bytes", (t) => {
  const { store, seed, path } = fixture(t)
  const invalidUtf8 = Buffer.concat([Buffer.from('{"x":"'), Buffer.from([255]), Buffer.from('"}')])
  const invalid = ["", "{", invalidUtf8, "null", "[]", '{"composer":null}', '{"composer":2}']
  for (const favoriteModels of [
    null,
    {},
    [first, null],
    [first, first],
    [{ ...first, harnessID: "invalid/id" }],
    [{ ...first, modelValue: "x\u007f" }],
    [{ ...first, modelValue: "x".repeat(257) }]
  ])
    invalid.push(JSON.stringify({ composer: { favoriteModels } }))

  for (const bytes of invalid) {
    seed(bytes)
    rejectStorage(store)
    assert.deepEqual(readFileSync(path), Buffer.from(bytes))
  }
})

test("a repeated JSON field cannot silently overwrite saved settings", (t) => {
  const { store, seed, path } = fixture(t)
  const source = '{"composer":{"favoriteModels":[]},"\\u0063omposer":{}}'
  seed(source)
  rejectStorage(store, /Duplicate/)
  assert.equal(readFileSync(path, "utf8"), source)
})

test("the limit of 64 favorites prevents eviction and rejects oversized lists", (t) => {
  const { store, seed, path } = fixture(t)
  const models = Array.from({ length: 64 }, (_, i) => ({ ...first, modelValue: "model-" + i }))
  seed(JSON.stringify({ composer: { favoriteModels: models } }))
  assert.deepEqual(store.set({ ...models[0], favorite: true }), models)
  assert.throws(() => store.set({ ...first, favorite: true }), /Too many/)
  assert.deepEqual(store.load(), models)
  assert.deepEqual(store.set({ ...models[0], favorite: false }), models.slice(1))

  const oversized = JSON.stringify({ composer: { favoriteModels: [...models, first] } })
  seed(oversized)
  rejectStorage(store, /Too many/)
  assert.equal(readFileSync(path, "utf8"), oversized)
})

test("the 64 KiB limit covers the entire UTF-8 profile before and after a change", (t) => {
  const { store, seed, path, directory } = fixture(t)
  const source = JSON.stringify({ note: "界".repeat(21000), composer: { favoriteModels: [first] } })
  const padding = 65536 - Buffer.byteLength(source)
  const full = source.replace("界", "界" + "x".repeat(padding))
  seed(full)
  assert.deepEqual(store.load(), [first])
  assert.throws(() => store.set({ ...second, favorite: true }), /too large/)
  assert.equal(readFileSync(path, "utf8"), full)
  assert.deepEqual(readdirSync(directory), ["model-picker.json"])

  seed(full + " ")
  rejectStorage(store, /too large/)
  assert.equal(readFileSync(path, "utf8"), full + " ")
})

test("a redirected ancestor or a replaced worktree root cannot supply a profile", (t) => {
  const { root, repo, store } = fixture(t)
  const alias = join(root, "alias")
  symlinkSync(repo, alias, directoryLink)
  rejectStorage(modelFavorites(alias), /worktree root/)
  mkdirSync(join(repo, "nested"))
  rejectStorage(modelFavorites(join(alias, "nested")), /worktree root/)

  renameSync(repo, join(root, "original"))
  mkdirSync(repo)
  rejectStorage(store, /worktree changed/)
  assert.deepEqual(readdirSync(repo), [])
})

for (const redirect of ["tmp", "tmp/blood", "tmp/blood/profile"]) {
  test("a redirected " + redirect + " never receives profile data", (t) => {
    const { root, repo, store } = fixture(t)
    const target = join(root, "outside")
    const link = join(repo, redirect)
    mkdirSync(target)
    mkdirSync(dirname(link), { recursive: true })
    symlinkSync(target, link, directoryLink)
    rejectStorage(store, /profile directory/)
    assert.deepEqual(readdirSync(target), [])
  })
}

test("the picker refuses file links, dangling links and non-files", (t) => {
  const { root, path, directory, store } = fixture(t)
  const target = join(root, "outside.json")
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  writeFileSync(target, "{}", { mode: 0o600 })
  for (const link of [linkSync, symlinkSync]) {
    link(target, path)
    rejectStorage(store, /Unsafe/)
    assert.equal(readFileSync(target, "utf8"), "{}")
    rmSync(path)
  }
  symlinkSync(join(root, "missing.json"), path)
  rejectStorage(store, /Unsafe/)
  rmSync(path)
  mkdirSync(path)
  rejectStorage(store, /Unsafe/)
})
