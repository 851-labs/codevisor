import assert from "node:assert/strict"
import { mkdtempSync, rmSync, realpathSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { modelFavorites } from "./model-favorites.mjs"
import { pickerSettings } from "./picker-settings.mjs"

const copper = { id: "copper", models: [{ id: "chat/β" }] }
const brass = { id: "brass", models: [{ id: "chat/β" }] }
const choice = { harness: "brass", model: "chat/β" }
const catalog = { route: "@models", ok: true, catalog: [copper, brass] }
const toggle = (favorite) => "@favorite:" + JSON.stringify({ ...choice, favorite })
const failed = { route: "@favorite", ok: false }

test("favorite changes use the exact provider and model even when display names collide", (t) => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "picker-")))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  const settings = pickerSettings(modelFavorites(repo), true)
  settings.models(catalog)
  assert.deepEqual(settings.change(toggle(true)), {
    route: "@favorite",
    ok: true,
    ...choice,
    favorite: true,
    favorites: [choice]
  })
  const frame = pickerSettings(modelFavorites(repo), false)
  frame.models(catalog)
  assert.deepEqual(frame.load(), { favorites: [choice], can_favorite: false })
  assert.deepEqual(frame.change(toggle(false)), failed)
  assert.deepEqual(settings.load(), { favorites: [choice], can_favorite: true })
  assert.deepEqual(settings.change(toggle(false)).favorites, [])
  assert.deepEqual(frame.load().favorites, [])
})

test("unavailable, malformed, ambiguous and out-of-catalog favorite writes are rejected", () => {
  let writes = 0
  const store = {
    set() {
      writes++
      return []
    }
  }
  const settings = pickerSettings(store, true)
  for (const invalid of [
    undefined,
    { ...catalog, ok: false },
    { ...catalog, route: "@send" },
    { ...catalog, catalog: [copper] },
    { ...catalog, catalog: [brass, brass] },
    { ...catalog, catalog: [{ ...brass, models: [...brass.models, ...brass.models] }] }
  ]) {
    settings.models(invalid)
    assert.deepEqual(settings.change(toggle(true)), failed)
  }
  settings.models(catalog)
  settings.models({ route: "@models-refresh", ok: true, waiting: true })
  assert.deepEqual(settings.change(toggle(true)), failed)
  settings.models(catalog)
  for (const line of [
    "@send:{}",
    "@favorite:{",
    toggle(1),
    toggle(true).replace("β", "b"),
    toggle(true) + " ".repeat(4096)
  ]) {
    assert.deepEqual(settings.change(line), failed)
  }
  assert.equal(writes, 0)
})

function fail() {
  throw new Error("storage unavailable")
}

test("an unavailable local store leaves model discovery and selection usable", () => {
  const settings = pickerSettings({ load: fail, set: fail }, true)
  settings.models(catalog)
  assert.deepEqual(settings.load(), { favorite_error: true, can_favorite: true })
  assert.deepEqual(settings.change(toggle(true)), failed)
})
