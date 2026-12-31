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
  symlinkSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { inspect } from "node:util"

import { generalPreferences } from "./general-preferences.mjs"

const defaults = { menu_bar: false, ask_quit: true, ask_working: true, appearance: "system" }
const customized = { menu_bar: true, ask_quit: false, ask_working: false, appearance: "dark" }
const rejected = { route: "@preferences", ok: false }
const filename = "general-preferences.json"
const outsideWidths = [
  ["sidebar_width", "259", "361"],
  ["inspector_width", "219", "401"]
]

function fixture(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "blood-general-")))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, "checkout")
  mkdirSync(repo)
  const directory = join(repo, "tmp", "blood", "profile")
  const path = join(directory, filename)

  function seed(contents) {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    writeFileSync(path, contents, { mode: 0o600 })
  }

  return { root, repo, directory, path, seed, store: generalPreferences(repo) }
}

function request(key, value) {
  return "@preferences:" + JSON.stringify({ key, value })
}

function accepted(key, preferences) {
  return { route: "@preferences", ok: true, key, preferences }
}

function assertUnavailable(store) {
  assert.deepEqual(store.change(request("appearance", "light")), rejected)
  assert.deepEqual(store.load(), { preferences: defaults, preferences_error: true })
}

test("loading defaults and setting an unchanged default leave the checkout empty", (t) => {
  const { repo, store } = fixture(t)
  const initial = store.load()
  assert.deepEqual(initial, { preferences: defaults, preferences_error: false })
  initial.preferences.menu_bar = true

  assert.deepEqual(store.change(request("menu_bar", "false")), accepted("menu_bar", defaults))
  assert.deepEqual(readdirSync(repo), [])
})

test("each change applies one typed value to the latest snapshot across clients", (t) => {
  const { repo, path, store } = fixture(t)
  const other = generalPreferences(repo)
  assert.deepEqual(other.load(), { preferences: defaults, preferences_error: false })

  const expected = { ...defaults }
  for (const [client, key, input, value] of [
    [store, "menu_bar", "true", true],
    [other, "ask_quit", "false", false],
    [store, "sidebar_width", "260", 260],
    [store, "ask_working", "false", false],
    [other, "inspector_width", "400", 400],
    [other, "appearance", "dark", "dark"],
    [store, "sidebar_width", "360", 360],
    [store, "menu_bar", "false", false],
    [other, "inspector_width", "220", 220],
    [other, "appearance", "system", "system"],
    [store, "ask_working", "true", true],
    [other, "ask_quit", "true", true],
    [store, "appearance", "light", "light"]
  ]) {
    expected[key] = value
    assert.deepEqual(client.change(request(key, input)), accepted(key, expected))
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), expected)
  }

  assert.deepEqual(generalPreferences(repo).load(), {
    preferences: expected,
    preferences_error: false
  })
})

test("an unchanged request preserves the original file and returns the current snapshot", (t) => {
  const { store, path, seed } = fixture(t)
  const saved = { ...customized, sidebar_width: 317 }
  const original = JSON.stringify(saved, null, 2)
  seed(original)
  assert.deepEqual(store.change(request("ask_quit", "false")), accepted("ask_quit", saved))
  assert.deepEqual(store.change(request("sidebar_width", "317")), accepted("sidebar_width", saved))
  assert.equal(readFileSync(path, "utf8"), original)
})

test("only canonical integer strings in the selected column's range can create widths", (t) => {
  const { store, repo } = fixture(t)
  for (const [key, low, high] of outsideWidths) {
    for (const value of [
      low,
      high,
      "300.1",
      "300.0",
      "3e2",
      "0300",
      " 300",
      "+300",
      300,
      ["300"],
      null
    ]) {
      assert.deepEqual(store.change(request(key, value)), rejected)
    }
  }
  assert.deepEqual(readdirSync(repo), [])
})

test("malformed stored widths lock the profile without rounding or replacing it", (t) => {
  const { store, path, seed } = fixture(t)
  for (const [key, low, high] of outsideWidths) {
    for (const token of [
      low,
      high,
      "300.00000000000000001",
      "3e2",
      '"300"',
      "null",
      '{"rawJSON":"300"}'
    ]) {
      const raw = `{"${key}":${token},${JSON.stringify(customized).slice(1)}`
      seed(raw)
      assertUnavailable(store)
      assert.deepEqual(store.change(request(key, "300")), rejected)
      assert.equal(readFileSync(path, "utf8"), raw)
    }
  }
})

test("changes stay in this checkout's general preferences and leave other profiles alone", (t) => {
  const { root, store, directory } = fixture(t)
  const sibling = join(root, "other-checkout")
  mkdirSync(sibling)
  mkdirSync(directory, { recursive: true })
  const pins = join(directory, "workspace-pins.json")
  const original = '{"pins":[]}'
  writeFileSync(pins, original)

  assert.deepEqual(store.load(), { preferences: defaults, preferences_error: false })
  assert.deepEqual(readdirSync(directory), ["workspace-pins.json"])
  const line = '@preferences:{"key":"menu_bar","value":"true"}'
  assert.deepEqual(store.change(line), accepted("menu_bar", { ...defaults, menu_bar: true }))
  assert.deepEqual(readdirSync(directory).toSorted(), [filename, "workspace-pins.json"])
  assert.equal(readFileSync(pins, "utf8"), original)
  assert.deepEqual(generalPreferences(sibling).load(), {
    preferences: defaults,
    preferences_error: false
  })
  assert.deepEqual(readdirSync(sibling), [])
})

test("only an unambiguous key and matching string value can create preferences", (t) => {
  const { store, repo } = fixture(t)
  const valid = request("menu_bar", "true")
  for (const line of [
    undefined,
    null,
    {},
    Buffer.from(valid),
    valid.replace("@preferences:", "@pin:"),
    valid + "\n",
    "@preferences:\r" + JSON.stringify({ key: "menu_bar", value: "true" }),
    "@preferences:{",
    "@preferences:null",
    '@preferences:[{"key":"menu_bar","value":"true"}]',
    '@preferences:{"key":"menu_bar","value":"true","path":"../other.json"}',
    '@preferences:{"key":"menu_bar","value":"true","__proto__":{}}',
    '@preferences:{"key":"ask_quit","\\u006bey":"menu_bar","value":"true"}',
    '@preferences:{"key":"menu_bar","value":"false","value":"true"}',
    request(undefined, "true"),
    request("menu_bar", undefined),
    request(["menu_bar"], "true"),
    request("../workspace-pins", "true"),
    request("__proto__", "true"),
    request("constructor", "true"),
    request("MENU_BAR", "true"),
    request("ask_working", true),
    request("ask_quit", 0),
    request("menu_bar", ["true"]),
    request("menu_bar", "TRUE"),
    request("menu_bar", " true"),
    request("menu_bar", "dark"),
    request("appearance", "false"),
    request("appearance", "auto"),
    request("appearance", null),
    request("appearance", ["dark"])
  ]) {
    assert.deepEqual(store.change(line), rejected, inspect(line))
  }
  assert.deepEqual(readdirSync(repo), [])
})

test("single-line JSON accepts either field order within the 256-byte limit", (t) => {
  const { store, repo } = fixture(t)
  const full = '@preferences:{"value":"light", "key":"appearance"}'.padEnd(256)
  assert.deepEqual(store.change(full + " "), rejected)
  assert.deepEqual(readdirSync(repo), [])
  assert.deepEqual(store.change(full), accepted("appearance", { ...defaults, appearance: "light" }))
})

test("corrupt, partial or ambiguous snapshots never supply values or get overwritten", (t) => {
  const { store, seed, path } = fixture(t)
  const valid = JSON.stringify(customized)
  seed(valid)
  assert.deepEqual(store.load(), { preferences: customized, preferences_error: false })

  for (const contents of [
    "",
    "{",
    "null",
    "[]",
    "{}",
    '{"menu_bar":false,' + valid.slice(1),
    valid.padEnd(64 * 1024 + 1),
    JSON.stringify({ ...customized, ask_quit: undefined }),
    JSON.stringify({ ...customized, extra: true }),
    JSON.stringify({ ...customized, menu_bar: "true" }),
    JSON.stringify({ ...customized, ask_quit: null }),
    JSON.stringify({ ...customized, ask_working: 0 }),
    JSON.stringify({ ...customized, appearance: "Dark" }),
    JSON.stringify({ ...customized, appearance: ["dark"] })
  ]) {
    seed(contents)
    assertUnavailable(store)
    assert.equal(readFileSync(path, "utf8"), contents)
  }

  seed(valid)
  assert.deepEqual(store.load(), { preferences: customized, preferences_error: false })
})

test("linked profile files cannot provide or receive general preferences", (t) => {
  const { root, store, directory, path } = fixture(t)
  const outside = join(root, "outside.json")
  const original = JSON.stringify(customized)
  mkdirSync(directory, { recursive: true })
  writeFileSync(outside, original)

  for (const link of [symlinkSync, linkSync]) {
    link(outside, path)
    assertUnavailable(store)
    assert.equal(readFileSync(outside, "utf8"), original)
    assert.equal(readFileSync(path, "utf8"), original)
    rmSync(path)
  }
})

test("a symlinked profile directory cannot redirect a first write", (t) => {
  const { root, directory, store } = fixture(t)
  const target = join(root, "outside")
  mkdirSync(target)
  mkdirSync(dirname(directory), { recursive: true })
  symlinkSync(target, directory, process.platform === "win32" ? "junction" : "dir")

  assertUnavailable(store)
  assert.deepEqual(readdirSync(target), [])
})

test("an unavailable or replaced checkout fails closed", (t) => {
  const { root, repo, store } = fixture(t)
  renameSync(repo, join(root, "original"))
  assertUnavailable(generalPreferences(repo))
  mkdirSync(repo)
  assertUnavailable(store)
  assert.deepEqual(readdirSync(repo), [])
})

test("a sidebar grouping override leaves older saved settings intact", (t) => {
  const { seed, store, path } = fixture(t)
  seed(JSON.stringify(customized))
  assert.deepEqual(store.load(), { preferences: customized, preferences_error: false })
  for (const choice of ["flat", "machine", "project", "automatic"]) {
    const preferences = { ...customized, sidebar_grouping: choice }
    assert.deepEqual(
      store.change(request("sidebar_grouping", choice)),
      accepted("sidebar_grouping", preferences)
    )
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), preferences)
    assert.deepEqual(store.load().preferences, preferences)
  }
  for (const invalid of ["", "true", "None", "Machine", "custom", false, null]) {
    assert.deepEqual(store.change(request("sidebar_grouping", invalid)), rejected)
  }
  assert.equal(store.load().preferences.sidebar_grouping, "automatic")
})

test("unknown grouping choices cannot silently replace saved settings", (t) => {
  const { seed, store } = fixture(t)
  seed(JSON.stringify({ ...defaults, sidebar_grouping: "other" }))
  assertUnavailable(store)
})

test("sidebar properties save independently on top of a legacy profile", (t) => {
  const { seed, repo, store, path } = fixture(t)
  const saved = { ...customized, sidebar_grouping: "machine" }
  seed(JSON.stringify(saved))
  assert.deepEqual(store.load().preferences, saved)
  for (const key of [
    "sidebar_pr",
    "sidebar_machine",
    "sidebar_status",
    "sidebar_project",
    "sidebar_branch",
    "sidebar_handle"
  ]) {
    for (const enabled of [false, true]) {
      saved[key] = enabled
      assert.deepEqual(store.change(request(key, String(enabled))), accepted(key, saved))
      assert.deepEqual(generalPreferences(repo).load().preferences, saved)
    }
    for (const value of [false, 1, "on", "True", "hide", null]) {
      assert.deepEqual(store.change(request(key, value)), rejected)
    }
  }
  assert.deepEqual(store.change(request("sidebar_title", "false")), rejected)
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), saved)
})

test("invalid sidebar properties lock the profile without rewriting it", (t) => {
  const { seed, store, path } = fixture(t)
  for (const bad of ["true", ["status"], 1, null]) {
    const raw = JSON.stringify({ ...customized, sidebar_status: bad })
    seed(raw)
    assertUnavailable(store)
    assert.equal(readFileSync(path, "utf8"), raw)
  }
})

test("notification choices preserve older profiles and accept only supported tones and switches", (t) => {
  const { store, seed, repo } = fixture(t)
  seed(JSON.stringify(customized))
  const expected = { ...customized }
  for (const [key, value] of Object.entries({
    notifications: true,
    notice_banners: false,
    notice_sounds: true,
    finished_tone: "Glass",
    action_tone: "Hero"
  })) {
    expected[key] = value
    assert.deepEqual(store.change(request(key, String(value))), accepted(key, expected))
  }
  for (const [key, value] of [
    ["notifications", "1"],
    ["notice_banners", "yes"],
    ["action_tone", "other"],
    ["finished_tone", "/file"]
  ])
    assert.deepEqual(store.change(request(key, value)), rejected)
  assert.deepEqual(generalPreferences(repo).load(), {
    preferences: expected,
    preferences_error: false
  })
})

test("notification sounds persist across launches and removal resets both matching events together", (t) => {
  const { store, repo } = fixture(t)
  const key = "custom-673287471928327"
  for (const event of ["finished_tone", "action_tone"])
    assert.ok(store.change(request(event, key)).ok)
  const saved = { ...defaults, action_tone: key, finished_tone: key }
  assert.deepEqual(generalPreferences(repo).load().preferences, saved)
  assert.deepEqual(
    store.change(request("forget_tone", key)),
    accepted("forget_tone", { ...defaults, finished_tone: "Glass", action_tone: "Ping" })
  )
  assert.deepEqual(generalPreferences(repo).load().preferences, {
    ...defaults,
    finished_tone: "Glass",
    action_tone: "Ping"
  })
})

test("forgetting a sound leaves a newer choice and unrelated preferences intact", (t) => {
  const { store, seed } = fixture(t)
  const sound = "custom-100000000000000"
  seed(JSON.stringify({ ...customized, finished_tone: sound, action_tone: sound }))
  assert.ok(store.change(request("action_tone", "Tink")).ok)
  for (const value of [
    "Glass",
    "custom-000000000000000",
    "custom-10000000000000",
    sound + "0",
    sound + "/clip.caf"
  ]) {
    assert.deepEqual(store.change(request("forget_tone", value)), rejected)
    if (value !== "Glass") assert.deepEqual(store.change(request("action_tone", value)), rejected)
  }
  assert.deepEqual(
    store.change(request("forget_tone", sound)),
    accepted("forget_tone", {
      ...customized,
      finished_tone: "Glass",
      action_tone: "Tink"
    })
  )
})

test("installed notification tones persist by bounded catalog ID and cannot be removed", (t) => {
  const { store, repo } = fixture(t)
  const a = "system-1000000000000000"
  const b = "system-1999999999999999"
  assert.ok(store.change(request("finished_tone", a)).ok)
  assert.ok(store.change(request("action_tone", b)).ok)
  for (const invalid of [
    "system-2000000000000000",
    "system-0999999999999999",
    "system-100000000000000",
    "system-100000000000000a",
    "system-/path/to/audio.wav"
  ])
    assert.deepEqual(store.change(request("action_tone", invalid)), rejected)
  assert.deepEqual(store.change(request("forget_tone", a)), rejected)
  assert.deepEqual(generalPreferences(repo).load().preferences, {
    ...defaults,
    finished_tone: a,
    action_tone: b
  })
})
