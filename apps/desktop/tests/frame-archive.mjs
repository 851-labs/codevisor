import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { frameInput, frameOptions } from "../dev-frame.mjs"

const worktree = { origin: "http://127.0.0.1:48923", pid: 27, bootId: "this-run" }
const pane = "aa7a394c-fe11-49c9-85c2-02d426d269fe"
const archive = `archive:${pane}`

function optionsFor(t) {
  const directory = mkdtempSync(join(tmpdir(), "archive-frame-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const output = join(directory, "frame.png")
  return (...flags) => frameOptions(["--worktree", "--output", output, ...flags], worktree)
}

test("an archive passes the pane separately from active chat and file targets", (t) => {
  const options = optionsFor(t)
  const light = options("--tab", archive)
  const request = JSON.parse(frameInput(light, {}, -1))
  assert.equal(request.archive, pane)
  assert.equal(request.dark, false)
  assert.equal(request.sidebar, true)
  assert.equal(request.inspector, false)
  assert.equal(Object.hasOwn(request, "tab"), false)
  assert.equal(Object.hasOwn(request, "file"), false)

  const dark = options(
    `--tab=archive:${pane.toUpperCase()}`,
    "--dark",
    "--hide-sidebar",
    "--size=640x420",
    "--scale=2",
    "--no-build",
    "--timings"
  )
  assert.equal(dark.build, false)
  assert.deepEqual(JSON.parse(frameInput(dark, {}, -1)), {
    ...request,
    archive: pane.toUpperCase(),
    dark: true,
    sidebar: false,
    width: 640,
    height: 420,
    scale: 2,
    timings: true
  })
})

test("an archive requires a single hyphenated pane UUID in one worktree", (t) => {
  const options = optionsFor(t)
  for (const id of ["", "invalid", pane.replaceAll("-", ""), `file:${pane}`, `${pane}/extra`]) {
    assert.throws(() => options("--tab", `archive:${id}`), /UUID for --tab/)
  }
  for (const other of [pane, `file:${pane}`, archive]) {
    assert.throws(() => options("--tab", archive, "--tab", other), /one --tab/)
    assert.throws(() => options("--tab", other, "--tab", archive), /one --tab/)
  }
  assert.throws(() => options("--tab", archive, "--worktree"), /--worktree once/)
})

test("archive controls fail before reading an attachment or accepting draft input", (t) => {
  const options = optionsFor(t)
  for (const [flag, ...values] of [
    ["--preview"],
    ["--draft-stdin"],
    ["--attachment", "missing.png"],
    ["--lightbox"],
    ["--opening"],
    ["--models"],
    ["--harness", "studio"],
    ["--model", "small"],
    ["--effort", "high"],
    ["--worked", pane],
    ["--tools"],
    ["--above-bottom", "0"],
    ["--info"],
    ["--inspector"],
    ["--rename"],
    ["--bots"],
    ["--thread", pane],
    ["--palette"],
    ["--sidebar-drawer", "--size", "640x420"],
    ["--layout", "custom.json"]
  ]) {
    assert.throws(() => options(flag, ...values, "--tab", archive), new RegExp(`archive:.*${flag}`))
  }
})
