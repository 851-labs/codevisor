import assert from "node:assert/strict"
import fs from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { describe, test } from "node:test"

import { generalPreferences } from "../general-preferences.mjs"
import { isProfileRecord } from "../local-profile.mjs"
import { localProfile } from "./profile.mjs"

const filename = "workspace-pins.json"
const limit = 64 * 1024

function fixture(t) {
  const root = fs.mkdtempSync(join(tmpdir(), "blood-packaged-profile-"))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const home = join(fs.realpathSync.native(root), "home")
  fs.mkdirSync(home, { mode: 0o700 })
  const library = join(home, "Library")
  const support = join(library, "Application Support")
  const folder = join(support, "Codevisor Blood")
  const path = join(folder, filename)
  const read = localProfile(home, "workspace-pins")

  function seed(bytes, file = path) {
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
    fs.writeFileSync(file, bytes, { mode: 0o600 })
  }

  return { home, library, support, folder, path, read, seed }
}

function mode(path) {
  return fs.lstatSync(path).mode & 0o7777
}

describe("packaged Blood profiles", { skip: process.platform === "win32" }, () => {
  test("defaults match General without creating anything or sharing mutable state", (t) => {
    const { home, folder, read, seed } = fixture(t)
    const general = localProfile(home, "general-preferences")
    const expected = generalPreferences(home).load()
    assert.equal(expected.preferences_error, false)
    const snapshot = general()
    assert.deepEqual(snapshot.profile, expected.preferences)
    snapshot.save()
    snapshot.profile.menu_bar = true
    assert.deepEqual(general().profile, expected.preferences)
    read().save()
    assert.deepEqual(fs.readdirSync(home), [])

    const path = join(folder, "general-preferences.json")
    seed("{}", path)
    assert.throws(general, /Incomplete/)
    assert.equal(fs.readFileSync(path, "utf8"), "{}")
  })

  test("only an edited profile is created, private and independent of checkout data", (t) => {
    const { home, library, support, folder, path, read } = fixture(t)
    const checkout = join(home, "tmp", "blood", "profile")
    fs.mkdirSync(checkout, { recursive: true })
    const other = join(checkout, filename)
    fs.writeFileSync(other, '{"pins":["development"]}')
    const edit = read()
    assert.deepEqual(edit.profile, {})
    edit.profile.pins = [{ key: "a".repeat(64), pinned: false }]
    edit.save()

    assert.deepEqual(fs.readdirSync(home).toSorted(), ["Library", "tmp"])
    assert.deepEqual(fs.readdirSync(library), ["Application Support"])
    assert.deepEqual(fs.readdirSync(support), ["Codevisor Blood"])
    assert.deepEqual(fs.readdirSync(folder), [filename])
    assert.equal(mode(folder), 0o700)
    assert.equal(mode(path), 0o600)
    assert.equal(fs.statSync(path).nlink, 1)
    assert.deepEqual(JSON.parse(fs.readFileSync(path, "utf8")), edit.profile)
    assert.equal(fs.readFileSync(other, "utf8"), '{"pins":["development"]}')
  })

  test("general widths and future fields retain exact numeric tokens through edits", (t) => {
    const { home, folder, seed } = fixture(t)
    const general = localProfile(home, "general-preferences")
    const edit = general()
    edit.profile.sidebar_width = 317
    edit.save()
    const width = general().profile.sidebar_width
    assert.equal(width.rawJSON, "317")
    assert.equal(isProfileRecord(width), false)

    const path = join(folder, "model-picker.json")
    seed('{"revision":9007199254740993,"other":[3e2],"label":"a:\\"b"}', path)
    const models = localProfile(home, "model-picker")()
    models.profile.composer = { favoriteModels: [] }
    models.save()
    const saved = fs.readFileSync(path, "utf8")
    assert.match(saved, /"revision":9007199254740993/)
    assert.match(saved, /"other":\[3e2\]/)
    assert.equal(JSON.parse(saved).label, 'a:"b')
    assert.deepEqual(localProfile(home, "project-stars")().profile, {})
    assert.deepEqual(localProfile(home, "workspace-sections")().profile, {})
    assert.deepEqual(fs.readdirSync(folder).toSorted(), [
      "general-preferences.json",
      "model-picker.json"
    ])
  })

  test("untrusted names and noncanonical homes cannot select a destination", (t) => {
    const { home } = fixture(t)
    for (const name of ["../workspace-pins", "settings", "workspace-pins.json", ["model-picker"]])
      assert.throws(() => localProfile(home, name), /profile name/)
    for (const root of ["", "/", "relative", home + "/.", home + "/nested/.."])
      assert.throws(() => localProfile(root, "model-picker"), /absolute user home/)
    assert.deepEqual(fs.readdirSync(home), [])
  })

  test("corrupt records and escaped duplicate fields never become editable snapshots", (t) => {
    const { read, seed, path } = fixture(t)
    const invalid = Buffer.concat([Buffer.from('{"x":"'), Buffer.from([255]), Buffer.from('"}')])
    for (const source of ["", "{", "null", "1", "[]", invalid, '{"x":[{"a":1,"\\u0061":2}]}']) {
      seed(source)
      assert.throws(read)
      assert.deepEqual(fs.readFileSync(path), Buffer.from(source))
    }
  })

  test("the byte limit includes the newline and applies before creating directories", (t) => {
    const { home, read, seed, path } = fixture(t)
    const edit = read()
    const padding = limit - Buffer.byteLength('{"note":"界"}\n')
    edit.profile.note = "界" + "x".repeat(padding + 1)
    assert.throws(edit.save, /too large/)
    assert.deepEqual(fs.readdirSync(home), [])
    edit.profile.note = edit.profile.note.slice(0, -1)
    edit.save()
    assert.equal(fs.statSync(path).size, limit)
    assert.equal(read().profile.note, edit.profile.note)
    seed(fs.readFileSync(path, "utf8") + " ")
    assert.throws(read, /too large/)
  })

  test("newer creations and same-size replacements win over stale edits", (t) => {
    const { home, read, folder, path } = fixture(t)
    const other = localProfile(home, "workspace-pins")
    const missing = read()
    missing.profile.note = "old"
    const first = other()
    first.profile.note = "one"
    first.save()
    assert.throws(missing.save, /profile changed/)

    const stale = read()
    stale.profile.note = "old"
    const before = fs.statSync(path, { bigint: true })
    const next = other()
    next.save()
    assert.equal(fs.statSync(path, { bigint: true }).ino, before.ino)
    next.profile.note = "two"
    next.save()
    assert.notEqual(fs.statSync(path, { bigint: true }).ino, before.ino)
    assert.throws(stale.save, /profile changed/)
    assert.deepEqual(read().profile, { note: "two" })
    assert.deepEqual(fs.readdirSync(folder), [filename])
  })

  test("an interrupted replacement leaves the original intact and retryable", (t) => {
    const { read, seed, path, folder } = fixture(t)
    seed('{"pins":[]}')
    const edit = read()
    edit.profile.note = "updated"
    const failure = t.mock.method(fs, "renameSync", () => {
      throw new Error("Interrupted replacement")
    })
    assert.throws(edit.save, /Interrupted replacement/)
    failure.mock.restore()
    assert.equal(fs.readFileSync(path, "utf8"), '{"pins":[]}')
    assert.deepEqual(fs.readdirSync(folder), [filename])
    edit.save()
    assert.equal(read().profile.note, "updated")
  })

  test("a competing first save during staging is never overwritten", (t) => {
    const { read, folder, seed, path } = fixture(t)
    const edit = read()
    edit.profile.note = "pending"
    const sync = fs.fsyncSync
    t.mock.method(fs, "fsyncSync", (file) => {
      sync(file)
      seed('{"note":"winner"}')
    })

    assert.throws(edit.save, /profile changed/)
    assert.equal(fs.readFileSync(path, "utf8"), '{"note":"winner"}')
    assert.deepEqual(fs.readdirSync(folder), [filename])
  })

  test("a substituted staging link is neither published nor removed by cleanup", (t) => {
    const { read, folder, seed, path } = fixture(t)
    seed("{}")
    const edit = read()
    edit.profile.note = "updated"
    const sync = fs.fsyncSync
    let link
    t.mock.method(fs, "fsyncSync", (file) => {
      sync(file)
      const staged = fs.readdirSync(folder).filter((name) => name !== filename)
      assert.equal(staged.length, 1)
      link = join(folder, staged[0])
      fs.unlinkSync(link)
      fs.symlinkSync(path, link)
    })

    assert.throws(edit.save, /profile/)
    assert.equal(fs.readlinkSync(link), path)
    assert.equal(fs.readFileSync(path, "utf8"), "{}")
  })

  test("rejects unsafe ownership and modes without repairing them", (t) => {
    const { home, library, support, folder, path, seed, read } = fixture(t)
    seed("{}")
    const edit = read()
    edit.profile.pins = []
    for (const dir of [home, library, support]) fs.chmodSync(dir, 0o755)
    assert.deepEqual(read().profile, {})
    for (const entry of [home, library, support, folder, path]) {
      const original = mode(entry)
      const forbidden = [0o020, 0o002]
      if (entry === folder || entry === path) forbidden.push(0o040, 0o004)
      if (entry === path) forbidden.push(0o100)
      for (const bit of forbidden) {
        fs.chmodSync(entry, original | bit)
        assert.throws(read, /profile/)
        assert.throws(edit.save, /profile/)
        assert.equal(mode(entry), original | bit)
        fs.chmodSync(entry, original)
      }
    }
    const foreign = process.geteuid() + 1
    t.mock.method(process, "geteuid", () => foreign)
    assert.throws(read, /Unsafe/)
    assert.throws(edit.save, /Unsafe/)
    assert.equal(fs.readFileSync(path, "utf8"), "{}")
  })

  test("a first edit cannot follow a redirected ancestor or a replacement folder", (t) => {
    const { home, library, support, folder } = fixture(t)
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
    for (const dir of [home, library, support, folder]) {
      const edit = localProfile(home, "workspace-pins")()
      edit.profile.pins = []
      const moved = dir + "-moved"
      fs.renameSync(dir, moved)
      fs.symlinkSync(moved, dir)
      assert.throws(() => localProfile(home, "workspace-pins")(), /directory/)
      assert.throws(edit.save, /directory/)
      assert.deepEqual(fs.readdirSync(folder), [])
      fs.unlinkSync(dir)
      fs.mkdirSync(dir, { mode: 0o700 })
      assert.throws(edit.save, /directory changed/)
      assert.deepEqual(fs.readdirSync(dir), [])
      fs.rmdirSync(dir)
      fs.renameSync(moved, dir)
    }
  })

  test("linked and nonregular destinations cannot supply or receive edits", (t) => {
    const { home, path, folder, read } = fixture(t)
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
    const target = join(dirname(home), "outside.json")
    fs.writeFileSync(target, "{}", { mode: 0o600 })
    const edit = read()
    edit.profile.pins = []
    for (const create of [
      () => fs.linkSync(target, path),
      () => fs.symlinkSync(target, path),
      () => fs.symlinkSync(target + "-missing", path),
      () => fs.mkdirSync(path)
    ]) {
      create()
      assert.throws(read, /Unsafe/)
      assert.throws(edit.save, /Unsafe/)
      assert.equal(fs.readFileSync(target, "utf8"), "{}")
      assert.equal(fs.existsSync(target + "-missing"), false)
      fs.rmSync(path, { recursive: true })
    }
  })
})
