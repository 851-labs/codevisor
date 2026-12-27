import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { frameInput, frameOptions } from "../dev-frame.mjs"

const local = { origin: "http://127.0.0.1:48923", pid: 27, bootId: "this-run" }
const id = "aa7a394c-fe11-49c9-85c2-02d426d269fe"

function frameArgs(t) {
  const directory = mkdtempSync(join(tmpdir(), "picker-frame-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return ["--worktree", "--output", join(directory, "picker.png")]
}

test("a project frame preserves the worktree, display and New Chat choice", (t) => {
  const args = frameArgs(t)
  const display = ["--size=640x600", "--scale", "2", "--dark", "--hide-sidebar"]
  const choice = ["--harness", "studio", "--model", "lab/Spark-1.3"]
  const options = frameOptions(
    [...args, ...display, "--projects", ...choice, "--timings", "--no-build"],
    local
  )
  assert.equal(options.build, false)
  assert.deepEqual(JSON.parse(frameInput(options, {}, -1)), {
    port: 48923,
    pid: local.pid,
    bootId: local.bootId,
    projects: true,
    launch: { harness: "studio", model: "lab/Spark-1.3" },
    tools: false,
    aboveBottom: 0,
    sidebar: false,
    inspector: false,
    dark: true,
    timings: true,
    width: 640,
    height: 600,
    scale: 2,
    output: args.at(-1),
    dimensions: {}
  })
})

test("New Chat accepts only one picker switch without a value", (t) => {
  const args = frameArgs(t)
  const options = (...flags) => frameOptions([...args, ...flags], local)
  for (const flag of ["--models", "--projects"]) {
    assert.throws(() => options(flag, flag), new RegExp(`${flag} once`))
    assert.throws(() => options(`${flag}=false`), new RegExp(flag))
  }
  assert.throws(() => options("--models", "--projects"), /--projects .*--models/)
})

test("project frames require one worktree and reject repeated inputs and display flags", (t) => {
  const args = frameArgs(t)
  const output = args.at(-1)
  args.push("--projects")
  assert.throws(() => frameOptions(args.slice(1), local), /--worktree/)
  assert.throws(() => frameOptions(args, undefined), /--worktree/)
  assert.throws(() => frameOptions([...args, "--worktree"], local), /--worktree once/)
  assert.throws(() => frameOptions([...args, "--output", output], local), /--output once/)

  const flags = [
    "--draft-stdin",
    "--harness=studio",
    "--model=spark",
    "--effort=max",
    "--size=640x600",
    "--scale=2",
    "--hide-sidebar",
    "--dark",
    "--timings",
    "--no-build"
  ]
  const options = (...extra) => frameOptions([...args, ...flags, ...extra], local)
  assert.equal(options().draftStdin, true)
  for (const flag of flags) {
    const [name] = flag.split("=")
    assert.throws(() => options(flag), new RegExp(`${name} once`))
  }
})

test("project frames reject other targets and overlays before loading their inputs", (t) => {
  const args = [...frameArgs(t), "--projects"]
  for (const [flag, ...values] of [
    ["--tab", id],
    ["--tab", "file:" + id],
    ["--tab", "archive:" + id],
    ["--bots"],
    ["--thread", id],
    ["--palette"],
    ["--rename"],
    ["--opening", "--draft-stdin", "--harness", "studio", "--model", "spark"],
    ["--attachment", "missing.png"],
    ["--lightbox"],
    ["--sidebar-drawer", "--size", "640x600"],
    ["--info"],
    ["--inspector"],
    ["--preview"],
    ["--worked", id],
    ["--tools"],
    ["--above-bottom", "0"],
    ["--layout", "missing.json"]
  ]) {
    const options = () => frameOptions([...args, flag, ...values], local)
    assert.throws(options, new RegExp(`--projects .*${flag}`))
  }
})
