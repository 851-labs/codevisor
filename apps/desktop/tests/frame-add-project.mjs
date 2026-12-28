import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { frameInput, frameOptions } from "../dev-frame.mjs"

const server = { origin: "http://127.0.0.1:48923", pid: 27, bootId: "this-run" }

test("Add Project uses an empty sheet in a verified window across displays", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "project-frame-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const args = [
    "--worktree",
    "--new-project",
    "--hide-sidebar",
    "--output",
    join(dir, "project.png")
  ]
  const options = frameOptions([...args, "--variant", "480x600@2x:dark"], server)
  const input = JSON.parse(frameInput(options, {}, -1))
  assert.equal(input.newProject, true)
  assert.equal(input.sidebar, false)
  assert.equal(input.bootId, server.bootId)
  assert.equal(input.variants.length, 1)
  assert.equal(input.variants[0].width, 480)
  assert.equal(Object.hasOwn(input, "launch"), false)
  assert.equal(Object.hasOwn(input, "folders"), false)
})

test("the isolated Add Project request rejects other screens before connecting", () => {
  for (const flags of [
    [],
    ["--new-project"],
    ["--worktree"],
    ["--palette"],
    ["--bots"],
    ["--draft-stdin"],
    ["--models"],
    ["--projects"],
    ["--harness", "main"],
    ["--tab", "a"],
    ["--attachment", "picture.png"]
  ]) {
    const args = flags.length ? ["--worktree", "--new-project", ...flags] : ["--new-project"]
    assert.throws(() => frameOptions(args, assert.fail), /--new-project/)
  }
})
