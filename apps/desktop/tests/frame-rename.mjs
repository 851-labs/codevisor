import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { frameInput, frameOptions } from "../dev-frame.mjs"

const local = { origin: "http://127.0.0.1:48923", pid: 27, bootId: "this-run" }
const id = "aa7a394c-fe11-49c9-85c2-02d426d269fe"

function request(frame) {
  return JSON.parse(frameInput(frame, {}, -1))
}

function frameArgs(t) {
  const directory = mkdtempSync(join(tmpdir(), "rename-frame-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return ["--worktree", "--output", join(directory, "rename.png")]
}

test("Rename Workspace sends only the selected tab and display options to the renderer", (t) => {
  const args = frameArgs(t)
  const options = (...flags) => frameOptions([...args, ...flags], local)
  assert.equal(Object.hasOwn(request(options("--tab", id)), "rename"), false)

  const chat = request(options("--tab", id, "--rename"))
  assert.equal(chat.rename, true)
  assert.equal(chat.tab, id)
  assert.equal(chat.file, undefined)
  assert.equal(chat.dark, false)
  assert.equal(chat.sidebar, true)

  const file = options(
    "--rename",
    `--tab=file:${id}`,
    "--size=640x420",
    "--scale",
    "2",
    "--hide-sidebar",
    "--dark",
    "--timings",
    "--no-build"
  )
  assert.equal(file.build, false)
  assert.deepEqual(request(file), {
    port: 48923,
    pid: local.pid,
    bootId: local.bootId,
    rename: true,
    file: id,
    tools: false,
    aboveBottom: 0,
    sidebar: false,
    inspector: false,
    dark: true,
    timings: true,
    width: 640,
    height: 420,
    scale: 2,
    output: args.at(-1),
    dimensions: {}
  })
})

test("rename requires exactly one worktree, tab and set of display flags", (t) => {
  const args = frameArgs(t)
  const rename = [...args, "--tab", id, "--rename"]
  const options = (...flags) => frameOptions([...rename, ...flags], local)
  assert.throws(() => frameOptions(rename.slice(1), local), /--worktree/)
  assert.throws(() => frameOptions(rename, undefined), /--worktree/)
  assert.throws(() => frameOptions([...args, "--rename"], local), /one --tab/)
  assert.throws(() => options("--tab", `file:${id}`), /one --tab/)
  assert.throws(() => options("--rename=false"), /--rename/)
  for (const tab of ["", "unknown", "file:", "file:unknown"]) {
    assert.throws(() => frameOptions([...args, "--rename", "--tab", tab], local), /UUID for --tab/)
  }
  assert.throws(() => options("--rename"), /--rename once/)
  assert.throws(() => options("--worktree"), /--worktree once/)
  assert.throws(() => options("--output", args.at(-1)), /--output once/)
  assert.throws(() => options("--dark", "--dark"), /--dark once/)
  assert.throws(() => options("--size=640x420", "--size", "800x600"), /--size once/)
})

test("rename rejects competing frame controls before reading drafts or attachments", (t) => {
  const args = [...frameArgs(t), "--rename"]
  for (const [flag, ...values] of [
    ["--bots"],
    ["--thread", id],
    ["--palette"],
    ["--sidebar-drawer", "--size", "640x420"],
    ["--preview"],
    ["--info"],
    ["--inspector"],
    ["--models"],
    ["--harness", "studio"],
    ["--model", "small"],
    ["--effort", "high"],
    ["--opening"],
    ["--draft-stdin"],
    ["--attachment", "missing.png"],
    ["--lightbox"],
    ["--worked", id],
    ["--tools"],
    ["--above-bottom", "0"],
    ["--layout", "custom.json"]
  ]) {
    const tab = flag === "--preview" ? `file:${id}` : id
    const options = () => frameOptions([...args, "--tab", tab, flag, ...values], local)
    assert.throws(options, new RegExp(`--rename .*${flag}`))
  }
})
