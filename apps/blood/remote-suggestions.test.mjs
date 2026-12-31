import assert from "node:assert/strict"
import { posix } from "node:path"
import test from "node:test"

import { activeOffice, mac } from "./machine-reader-fixture.mjs"
import { folderOffice } from "./remote-folder-fixture.mjs"
import { remoteRoute } from "./remote-routes.mjs"

const route = "projects/recommendations?limit=12"

function item(path) {
  return { path, name: posix.basename(path), sessionCount: 2, lastActivity: "2026-08-27T13:00:00Z" }
}

async function chooser(t) {
  const f = await activeOffice(t)
  const site = folderOffice(f.data)
  const load = (op, folder, fields = {}) =>
    f.relay("@directory:" + JSON.stringify({ op, key: folder?.key, ...fields }))
  const { directory } = await load("browse")
  assert.equal(directory.path, site.home)
  assert.ok(!site.reads.includes(route))
  return { load, site, directory }
}

test("project recommendations are limited to the connected machine folder picker", () => {
  assert.equal(remoteRoute(route, "GET", false, true), true)
  assert.equal(remoteRoute(route, "GET", true, true), false)
  assert.equal(remoteRoute(route, "GET", false, false), false)
  for (const verb of ["POST", "PUT", "PATCH", "DELETE"])
    assert.equal(remoteRoute(route, verb, false, true), false)
  for (const search of ["", "?limit=20", "?limit=12&limit=1"]) {
    assert.equal(remoteRoute("projects/recommendations" + search, "GET", false, true), false)
  }
})

test(
  "recent remote folders omit registered paths and show distinct same-named checkouts in server order",
  mac,
  async (t) => {
    const { load, site, directory } = await chooser(t)
    const other = site.home + "/Drafts/Garden + 芽"
    site.folders.add(other)
    site.recent = [item(site.home + "/project"), item(other), item(site.garden), item(other)]
    const page = (await load("suggestions", directory)).directory
    assert.equal(page.suggestions, true)
    assert.notEqual(page.key, directory.key)
    assert.deepEqual(
      page.entries,
      [other, site.garden].map((location) => ({ name: "Garden + 芽", location, git: false }))
    )
    assert.equal((await load("child", directory, { index: 1 })).ok, false)
    const opened = (await load("child", page, { index: 0 })).directory
    assert.equal(opened.path, other)
    assert.ok(!opened.suggestions)
    assert.deepEqual(site.writes, [])
    const result = await load("use", opened, { confirmed: true })
    assert.equal(result.project_page.selected, "garden-1")
    assert.deepEqual(site.writes, [
      { method: "POST", route: "projects", body: { folderPath: other } }
    ])
  }
)

test(
  "a suggestions page cannot register a folder, create a directory or follow a supplied path",
  mac,
  async (t) => {
    const { load, site, directory } = await chooser(t)
    site.recent = [item(site.garden)]
    const page = (await load("suggestions", directory)).directory
    assert.equal((await load("use", page, { confirmed: true })).ok, false)
    assert.equal((await load("create", page, { value: "Other", confirmed: true })).ok, false)
    assert.equal((await load("child", page, { index: 1 })).ok, false)
    assert.equal((await load("child", page, { index: 0, value: site.garden })).ok, false)
    assert.equal((await load("child", page, { index: 0.5 })).ok, false)
    site.links.add(site.home)
    assert.equal((await load("child", page, { index: 0 })).ok, false)
    site.links.clear()
    site.folders.delete(site.garden)
    assert.equal((await load("child", page, { index: 0 })).ok, false)
    assert.equal((await load("back", page)).directory.path, site.home)
    assert.deepEqual(site.writes, [])
  }
)

test(
  "recommendations discard invalid folder names and reject unexpected envelopes without losing the current page",
  mac,
  async (t) => {
    const { load, site, directory } = await chooser(t)
    site.recent = [
      null,
      item("/"),
      item("relative"),
      item("/a/../b"),
      item("/a\u0000"),
      item("/\u202etest"),
      { path: site.garden, name: "Other" },
      item(site.garden)
    ]
    const page = (await load("suggestions", directory)).directory
    assert.equal(page.total, 1)
    assert.equal(page.entries[0].location, site.garden)
    for (const invalid of [{}, Array(13).fill(item(site.garden))]) {
      site.recent = invalid
      assert.equal((await load("refresh", page)).ok, false)
    }
    site.recent = []
    const refreshed = (await load("refresh", page)).directory
    assert.equal(refreshed.total, 0)
    assert.notEqual(refreshed.key, page.key)
    assert.equal((await load("child", page, { index: 0 })).ok, false)
    assert.equal((await load("back", refreshed)).directory.path, site.home)
    assert.deepEqual(site.writes, [])
  }
)
