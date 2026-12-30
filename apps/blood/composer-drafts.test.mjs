import assert from "node:assert/strict"
import fs from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, test } from "node:test"

import { composerDrafts } from "./composer-drafts.mjs"
import { chat, later } from "./delivery-fixture.mjs"
import { localProfile } from "./mac/profile.mjs"

const info = { id: "local", machineId: "mac-one", kind: "local" }
const { expected: route } = chat()
const filename = "composer-drafts.json"
const textLimit = 65536
const profileLimit = 4 * 1024 * 1024

function fixture(t) {
  const home = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), "blood-drafts-")))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const folder = join(home, "Library", "Application Support", "Codevisor Blood")
  const path = join(folder, filename)
  const profiles = (name) => localProfile(home, name)
  const open = (machine = info) => composerDrafts(profiles, machine)
  const contents = () => fs.readFileSync(path, "utf8")
  return { home, folder, path, profiles, open, contents }
}

describe("private Mac composer drafts", { skip: process.platform === "win32" }, () => {
  test("visiting chats and the start screen leaves an empty home untouched", (t) => {
    const { home, profiles, open } = fixture(t)
    const { load, change } = open()
    assert.deepEqual(profiles("composer-drafts")().profile, {})
    const start = load("new")
    const main = load(route)
    assert.notEqual(start.key, main.key)
    for (const draft of [start, main]) {
      assert.equal(typeof draft.key, "string")
      assert.ok(draft.key)
      assert.deepEqual(draft, { key: draft.key, text: "" })
      assert.equal(change(draft), true)
    }
    assert.deepEqual(load("new"), start)
    assert.deepEqual(load({ ...route }), main)
    assert.deepEqual(fs.readdirSync(home), [])
  })

  test("edits keep exact text and a stable reader key without storing routes or keys", (t) => {
    const { folder, path, open, contents } = fixture(t)
    const { load, change } = open()
    const { key } = load(route)
    const text = " \tFirst\r\nSecond\nThird\r🌱 e\u0301  \r\n"
    assert.equal(change({ key, text }), true)
    assert.deepEqual(fs.readdirSync(folder), [filename])
    assert.equal(fs.statSync(folder).mode & 0o7777, 0o700)
    assert.equal(fs.statSync(path).mode & 0o7777, 0o600)
    const before = fs.statSync(path, { bigint: true })
    assert.equal(change({ key, text }), true)
    assert.equal(fs.statSync(path, { bigint: true }).ino, before.ino)

    const moved = { ...route, pane: "reopened", root: "/moved", checkoutCreated: later }
    assert.deepEqual(load(moved), { key, text })
    const other = open()
    const restored = other.load(route)
    assert.deepEqual(restored, { key: restored.key, text })
    assert.notEqual(restored.key, key)
    assert.equal(other.change({ key, text: "foreign" }), false)
    assert.equal(change({ key: restored.key, text: "foreign" }), false)

    const saved = contents()
    for (const value of [key, restored.key, info.machineId, ...Object.values(route)])
      assert.ok(!saved.includes(value))
    for (const stored of Object.keys(JSON.parse(saved)))
      assert.equal(change({ key: stored, text: "forged" }), false)

    assert.equal(change({ key, text: " \t" }), true)
    assert.equal(open().load(route).text, " \t")
    assert.equal(change({ key, text: "" }), true)
    assert.deepEqual(load(route), { key, text: "" })
    assert.deepEqual(JSON.parse(contents()), {})
  })

  test("both server and machine separate start screens and identically named chats", (t) => {
    const { open } = fixture(t)
    const machines = [info, { ...info, machineId: "mac-two" }, { ...info, id: "another-server" }]
    for (const [index, machine] of machines.entries()) {
      const { load, change } = open(machine)
      const start = load("new")
      const main = load({ ...route, serverId: machine.id })
      assert.equal(start.text, "")
      assert.equal(main.text, "")
      assert.equal(change({ key: start.key, text: "start " + index }), true)
      assert.equal(change({ key: main.key, text: "chat " + index }), true)
    }
    for (const [index, machine] of machines.entries()) {
      const { load } = open(machine)
      assert.equal(load("new").text, "start " + index)
      assert.equal(load({ ...route, serverId: machine.id }).text, "chat " + index)
    }
  })

  test("another chat or a recreated session or workspace never inherits a draft", (t) => {
    const { open } = fixture(t)
    const { load, change } = open()
    const routes = [
      route,
      { ...route, id: "side" },
      { ...route, createdAt: later },
      { ...route, workspaceId: "another-workspace" },
      { ...route, workspaceCreated: later }
    ]
    const keys = new Set()
    for (const [index, target] of routes.entries()) {
      const { key, text } = load(target)
      assert.equal(text, "")
      assert.ok(!keys.has(key))
      keys.add(key)
      assert.equal(change({ key, text: "private " + index }), true)
    }
    const reader = open()
    for (const [index, target] of routes.entries())
      assert.equal(reader.load(target).text, "private " + index)
  })

  test("only managed storage and a local identity can issue handles", (t) => {
    const { home, open } = fixture(t)
    const broken = () => {
      throw new Error(home)
    }
    for (const reader of [
      composerDrafts(home, info),
      composerDrafts(broken, info),
      open({ id: info.id }),
      open({ machineId: info.machineId }),
      open({ ...info, kind: "remote" })
    ]) {
      assert.equal(reader.load("new"), undefined)
      assert.equal(reader.load(route), undefined)
      assert.equal(reader.change({ key: "new", text: "private" }), false)
    }
    assert.deepEqual(fs.readdirSync(home), [])
  })

  test("invalid routes, requests and guessed handles cannot select a draft", (t) => {
    const { home, open } = fixture(t)
    const { load, change } = open()
    for (const target of [
      null,
      route.id,
      { ...route, serverId: "different" },
      { ...route, id: "file:pane" },
      { ...route, workspaceId: "" },
      { ...route, createdAt: null },
      { ...route, workspaceCreated: "" }
    ])
      assert.equal(load(target), undefined)

    const { key } = load(route)
    for (const bad of ["new", route.id, route.root, "__proto__", [key], null])
      assert.equal(change({ key: bad, text: "private" }), false)
    const inherited = Object.create({ key, text: "private" })
    for (const invalid of [
      null,
      false,
      [],
      {},
      inherited,
      { key },
      { key, text: 1 },
      { key, text: "\ud800" }
    ])
      assert.equal(change(invalid), false)
    assert.deepEqual(fs.readdirSync(home), [])
  })

  test("the 65536 byte limit counts UTF-8 before JSON escaping", (t) => {
    const { open, path } = fixture(t)
    const { load, change } = open()
    const { key } = load(route)
    const chunk = '🌱\r\n"\\'
    const text = chunk.repeat(textLimit / Buffer.byteLength(chunk))
    assert.equal(Buffer.byteLength(text), textLimit)
    assert.equal(change({ key, text }), true)
    assert.ok(fs.statSync(path).size > textLimit)
    assert.equal(change({ key, text: text + "x" }), false)
    assert.deepEqual(load(route), { key, text })
    assert.equal(open().load(route).text, text)
  })

  test("only the draft profile grows beyond the original 64 KiB ceiling", (t) => {
    const { home, profiles, path } = fixture(t)
    for (const name of [
      "general-preferences",
      "model-picker",
      "project-stars",
      "workspace-sections"
    ]) {
      const edit = profiles(name)()
      edit.profile.note = "x".repeat(textLimit)
      assert.throws(edit.save, /too large/)
    }

    const read = profiles("composer-drafts")
    const edit = read()
    const padding = profileLimit - Buffer.byteLength('{"note":"界"}\n')
    edit.profile.note = "界" + "x".repeat(padding + 1)
    assert.throws(edit.save, /too large/)
    assert.deepEqual(fs.readdirSync(home), [])
    edit.profile.note = edit.profile.note.slice(0, -1)
    edit.save()
    assert.equal(fs.statSync(path).size, profileLimit)
    assert.equal(read().profile.note, edit.profile.note)
  })

  test("the full 4 MiB includes the newline and never evicts a different draft", (t) => {
    const { open, profiles, path, contents } = fixture(t)
    const { load, change } = open()
    const { key } = load("new")
    const read = profiles("composer-drafts")
    const seed = read()
    const full = "x".repeat(textLimit)
    for (let i = 1; i < profileLimit / textLimit; i++)
      seed.profile[i.toString(16).padStart(64, "0")] = full
    seed.save()

    const prefix = "界"
    assert.equal(change({ key, text: prefix }), true)
    const padding = profileLimit - fs.statSync(path).size
    const text = prefix + "x".repeat(padding)
    assert.ok(Buffer.byteLength(text) < textLimit)
    assert.equal(change({ key, text }), true)
    assert.equal(fs.statSync(path).size, profileLimit)
    assert.equal(open().load("new").text, text)

    const before = contents()
    assert.equal(change({ key, text: text + "x" }), false)
    assert.equal(contents(), before)
    assert.equal(change({ key, text: "" }), true)
    assert.deepEqual(read().profile, seed.profile)

    fs.writeFileSync(path, before + " ")
    assert.throws(read, /too large/)
    assert.equal(load("new"), undefined)
    assert.equal(change({ key, text: "overwrite" }), false)
    assert.equal(contents(), before + " ")
  })

  test("readers merge independent changes and reject stale creation, edit and deletion", (t) => {
    const { open } = fixture(t)
    const first = open()
    const other = open()
    const main = first.load(route)
    const start = first.load("new")
    const { key } = other.load(route)
    assert.equal(first.change({ key: main.key, text: "one" }), true)
    assert.equal(other.change({ key, text: "lost" }), false)
    assert.deepEqual(other.load(route), { key, text: "one" })

    assert.equal(first.change({ key: start.key, text: "independent" }), true)
    assert.equal(other.change({ key, text: "two" }), true)
    assert.equal(first.change({ key: main.key, text: "one" }), false)
    assert.equal(first.change({ key: main.key, text: "stale" }), false)
    assert.equal(first.change(main), false)
    assert.deepEqual(first.load(route), { key: main.key, text: "two" })
    assert.equal(first.change(main), true)
    assert.equal(other.change({ key, text: "resurrect" }), false)
    assert.deepEqual(other.load(route), { key, text: "" })
    assert.equal(other.load("new").text, "independent")
  })

  test("an intervening save during staging wins without stranding the losing edit", (t) => {
    const { open, folder } = fixture(t)
    const first = open()
    const other = open()
    const { key } = first.load(route)
    assert.equal(first.change({ key, text: "original" }), true)
    const start = other.load("new")
    const sync = fs.fsyncSync
    let committed
    const staging = t.mock.method(fs, "fsyncSync", (file) => {
      sync(file)
      staging.mock.restore()
      committed = other.change({ key: start.key, text: "winner" })
    })

    const edit = { key, text: "pending" }
    assert.equal(first.change(edit), false)
    assert.equal(committed, true)
    assert.deepEqual(fs.readdirSync(folder), [filename])
    assert.equal(open().load(route).text, "original")
    assert.equal(first.change(edit), true)
    assert.equal(open().load(route).text, "pending")
    assert.equal(open().load("new").text, "winner")
  })

  test("relaxed permissions or linked files block even a previously issued handle", (t) => {
    const { home, folder, path, open, contents } = fixture(t)
    const { load, change } = open()
    const { key } = load(route)
    assert.equal(change({ key, text: "private" }), true)
    const before = contents()

    function rejected() {
      assert.equal(load(route), undefined)
      assert.equal(change({ key, text: "replacement" }), false)
      assert.equal(contents(), before)
    }

    for (const entry of [folder, path]) {
      const mode = fs.statSync(entry).mode & 0o7777
      fs.chmodSync(entry, mode | 0o040)
      rejected()
      fs.chmodSync(entry, mode)
    }

    const target = join(home, "private.json")
    fs.linkSync(path, target)
    rejected()
    fs.unlinkSync(path)
    fs.symlinkSync(target, path)
    rejected()
    assert.equal(fs.readFileSync(target, "utf8"), before)
  })

  test("a folder replacement cannot redirect an existing reader to a fresh private file", (t) => {
    const { folder, path, open, contents } = fixture(t)
    const { load, change } = open()
    const { key } = load("new")
    assert.equal(change({ key, text: "original" }), true)
    const before = contents()
    fs.renameSync(folder, folder + "-previous")
    fs.mkdirSync(folder, { mode: 0o700 })
    fs.writeFileSync(path, before, { mode: 0o600 })
    assert.equal(load("new"), undefined)
    assert.equal(change({ key, text: "redirected" }), false)
    assert.equal(contents(), before)
  })

  test("corrupt or ambiguous records release no text or keys and are never repaired", (t) => {
    const { open, path, contents } = fixture(t)
    const { load, change } = open()
    const { key } = load(route)
    assert.equal(change({ key, text: "private" }), true)
    const [scope] = Object.keys(JSON.parse(contents()))
    for (const source of [
      '{"private":',
      '{"invalid":"private"}',
      '{"' + scope + '":"private","' + scope + '":"other"}',
      JSON.stringify({ [scope]: { text: "private" } }),
      JSON.stringify({ [scope]: "\udfff" }),
      JSON.stringify({ [scope]: "x".repeat(textLimit + 1) })
    ]) {
      fs.writeFileSync(path, source)
      assert.equal(load(route), undefined)
      assert.equal(change({ key, text: "" }), false)
      assert.equal(contents(), source)
    }
  })
})
