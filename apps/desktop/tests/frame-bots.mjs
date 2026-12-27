import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { frameInput, frameOptions } from "../dev-frame.mjs"

const local = { origin: "http://127.0.0.1:48923", pid: 27, bootId: "this-run" }
const tab = "aa7a394c-fe11-49c9-85c2-02d426d269fe"

function frameArgs(t) {
  const directory = mkdtempSync(join(tmpdir(), "bots-frame-"))
  t.after(() => rmSync(directory, { force: true, recursive: true }))
  return ["--worktree", "--bots", "--output", join(directory, "bots.png")]
}

test("Bots uses the checkout identity and supports docked, hidden and drawer sidebars", (t) => {
  const args = frameArgs(t)
  const request = (...flags) => {
    const options = frameOptions([...args, ...flags], local)
    return JSON.parse(frameInput(options, {}, -1))
  }

  const docked = request()
  assert.equal(docked.bots, true)
  assert.equal(docked.port, 48923)
  assert.equal(docked.pid, local.pid)
  assert.equal(docked.bootId, local.bootId)
  assert.equal(docked.sidebar, true)
  assert.equal(docked.sidebarDrawer, undefined)
  for (const key of ["tab", "file", "draft", "launch", "models"]) {
    assert.equal(Object.hasOwn(docked, key), false, key)
  }

  assert.equal(request("--hide-sidebar").sidebar, false)
  const drawer = ["--sidebar-drawer", "--size", "640x600"]
  const compact = request(...drawer, "--scale", "2", "--dark")
  assert.equal(compact.bots, true)
  assert.equal(compact.sidebarDrawer, true)
  assert.equal(compact.sidebar, true)
  assert.equal(compact.width, 640)
  assert.equal(compact.scale, 2)
  assert.equal(compact.dark, true)
  assert.throws(() => request(...drawer, "--hide-sidebar"), /--sidebar-drawer .*--hide-sidebar/)
  assert.throws(() => request("--sidebar-drawer"), /--sidebar-drawer .*720/)
})

test("Bots rejects every Code control before reading drafts or inspecting attachments", (t) => {
  const args = frameArgs(t)
  const options = (...flags) => frameOptions([...args, ...flags], local)
  assert.throws(() => options("--bots"), /--bots once/)
  assert.throws(() => options("--bots=false"), /--bots/)
  for (const [flag, ...values] of [
    ["--tab", tab],
    ["--tab", "file:" + tab],
    ["--tab", ""],
    ["--draft-stdin"],
    ["--attachment", "missing.png"],
    ["--opening"],
    ["--lightbox"],
    ["--models"],
    ["--harness", "studio"],
    ["--model", "small"],
    ["--effort", "low"],
    ["--preview"],
    ["--worked", tab],
    ["--tools"],
    ["--above-bottom", "0"],
    ["--inspector"]
  ]) {
    assert.throws(() => options(flag, ...values), new RegExp(`--bots .*${flag}`))
  }
})

test("Bots requires an explicit worktree with an exact loopback origin", (t) => {
  const args = frameArgs(t)
  assert.throws(() => frameOptions(args.slice(1), local), /--worktree/)
  assert.throws(() => frameOptions(args, undefined), /--worktree/)
  for (const origin of [
    [local.origin],
    "https://127.0.0.1:48923",
    "http://localhost:48923",
    "http://example.invalid:48923",
    "http://127.0.0.1:48923/other",
    "http://127.0.0.1:0",
    "http://127.0.0.1:80",
    "http://127.0.0.1:65536"
  ]) {
    assert.throws(() => frameOptions(args, { ...local, origin }), /worktree origin/)
  }
})
