import assert from "node:assert/strict"
import test from "node:test"

import { fixture, mac, prepared } from "./machine-reader-fixture.mjs"
import { modelFavorites } from "./model-favorites.mjs"

function favoriteLine(favorite, model = "large", harness = "codex") {
  return "@favorite:" + JSON.stringify({ harness, model, favorite })
}

test(
  "a remote model can be starred on this Mac after checking its own provider catalog",
  mac,
  async (t) => {
    const f = await fixture(t)
    const { key } = (await f.join()).machine_page
    const store = modelFavorites(f.context.storage)
    const relay = await prepared(f.next, key)
    const reply = await relay(favoriteLine(true))
    assert.deepEqual(reply, {
      route: "@favorite",
      ok: true,
      harness: "codex",
      model: "large",
      favorite: true,
      favorites: [{ harness: "codex", model: "large" }]
    })
    assert.deepEqual(store.load(), [{ harnessID: "codex", modelValue: "large" }])
    assert.equal((await relay(favoriteLine(true))).ok, true)
    assert.equal(store.load().length, 1)
    assert.equal((await relay(favoriteLine(false))).ok, true)
    assert.deepEqual(store.load(), [])
    assert.deepEqual(f.local, [])
    assert.deepEqual(f.data.log, [])
  }
)

test(
  "only offered remote models can be favorited and a refresh invalidates the previous choices",
  mac,
  async (t) => {
    const f = await fixture(t)
    const { key } = (await f.join()).machine_page
    const store = modelFavorites(f.context.storage)
    assert.equal((await f.next("@peer:" + key + ":" + favoriteLine(true))).ok, false)
    const relay = await prepared(f.next, key)
    for (const line of [
      favoriteLine(true, "absent"),
      favoriteLine(true, "large", "other"),
      favoriteLine("yes"),
      "@favorite:{"
    ]) {
      assert.equal((await relay(line)).ok, false)
    }
    assert.equal((await relay("@models-refresh")).ok, true)
    assert.equal((await relay(favoriteLine(true))).ok, false)
    assert.deepEqual(store.load(), [])
  }
)

test(
  "changed Cloud identity blocks a remote favorite without touching existing preferences",
  mac,
  async (t) => {
    const f = await fixture(t)
    const relay = await prepared(f.next, (await f.join()).machine_page.key)
    const store = modelFavorites(f.context.storage)
    const existing = store.set({ harnessID: "codex", modelValue: "here", favorite: true })
    f.account.userId = "changed"
    const reply = await relay(favoriteLine(true))
    assert.equal(reply.ok, false)
    assert.deepEqual(store.load(), existing)
    assert.deepEqual(f.data.log, [])
  }
)
