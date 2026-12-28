import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { frameInput, frameOptions } from "../dev-frame.mjs"

const local = { origin: "http://127.0.0.1:48923", pid: 27, bootId: "this-run" }
const id = "aa7a394c-fe11-49c9-85c2-02d426d269fe"

function frameArgs(t) {
  const directory = mkdtempSync(join(tmpdir(), "palette-frame-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return ["--worktree", "--output", join(directory, "palette.png")]
}

test("the palette preserves the worktree, selected content and display options", (t) => {
  const args = frameArgs(t)
  const display = ["--size", "640x600", "--hide-sidebar", "--scale", "2", "--dark"]
  const request = (...flags) => {
    const options = frameOptions([...args, ...display, ...flags], local)
    return JSON.parse(frameInput(options, {}, -1))
  }
  assert.equal(Object.hasOwn(request(), "palette"), false)
  const palette = {
    port: 48923,
    pid: local.pid,
    bootId: local.bootId,
    palette: true,
    tools: false,
    aboveBottom: 0,
    sidebar: false,
    inspector: false,
    dark: true,
    width: 640,
    height: 600,
    scale: 2,
    output: args.at(-1),
    dimensions: {}
  }
  assert.deepEqual(request("--palette"), palette)
  assert.deepEqual(request("--palette", "--tab", id), { ...palette, tab: id })
  assert.deepEqual(request(`--tab=file:${id}`, "--palette"), { ...palette, file: id })
  assert.deepEqual(request("--bots", "--palette"), { ...palette, bots: true })

  const paletteQuery = "  " + "🌿".repeat(63) + "  "
  const variant = "--variant=420x320@1x:light"
  assert.deepEqual(request("--palette-query", paletteQuery, "--palette", "--tab", id, variant), {
    ...palette,
    paletteQuery,
    tab: id,
    variants: [
      {
        width: 420,
        height: 320,
        scale: 1,
        dark: false,
        output: palette.output.replace(/\.png$/, "-420x320-1x-light.png")
      }
    ]
  })

  const launch = { harness: "studio", model: "lab/Spark-1.3" }
  const selected = ["--palette", "--harness", launch.harness, "--model", launch.model]
  assert.deepEqual(request(...selected), { ...palette, launch })
  assert.deepEqual(request(...selected, "--effort", "max"), {
    ...palette,
    launch: { ...launch, effort: "max" }
  })
})

function unverified(...flags) {
  return frameOptions(flags, assert.fail)
}

test("malformed palette queries fail before looking up the worktree", () => {
  const palette = ["--worktree", "--palette"]
  assert.throws(() => unverified("--worktree", "--palette-query=x"), /--palette-query.*--palette/)
  assert.throws(() => unverified("--palette", "--palette-query=x"), /--worktree/)
  assert.throws(() => unverified("--settings", "--palette-query=x"), /--settings.*--palette-query/)
  assert.throws(() => unverified(...palette, "--palette-query"), /--palette-query/)
  assert.throws(
    () => unverified(...palette, "--palette-query=x", "--palette-query", "x"),
    /--palette-query once/
  )

  for (const query of [
    "",
    " \u00a0\u2003\ufeff",
    "🌿".repeat(64) + "x",
    "x\0y",
    "x\ty",
    "x\ny",
    "x\ry",
    "x\u001fy",
    "x\u007fy",
    "x\u0080y",
    "x\u009fy",
    "x\u2028y",
    "x\u2029y",
    "x\ud800",
    "\udc00y"
  ]) {
    assert.throws(() => unverified(...palette, "--palette-query", query), /--palette-query/)
  }
})

test("the palette requires one worktree and an unambiguous target", (t) => {
  const args = frameArgs(t)
  const options = (...flags) => frameOptions([...args, "--palette", ...flags], local)
  assert.throws(() => frameOptions([...args.slice(1), "--palette"], local), /--worktree/)
  assert.throws(() => frameOptions([...args, "--palette"], undefined), /--worktree/)
  assert.throws(() => options("--worktree"), /--worktree once/)
  assert.throws(() => options("--palette"), /--palette once/)
  assert.throws(() => frameOptions([...args, "--palette=false"], local), /--palette/)
  assert.throws(() => options("--tab", id, "--tab", "file:" + id), /one --tab/)
  assert.throws(() => options("--tab", "file:unknown"), /UUID for --tab/)
  assert.throws(() => options("--bots", "--tab", id), /--bots .*--tab/)
})

test("palette model choices require New Chat without a chooser or draft", (t) => {
  const args = [...frameArgs(t), "--palette"]
  const options = (...flags) => frameOptions([...args, ...flags], local)
  const pair = ["--harness", "studio", "--model", "small"]
  for (const flags of [
    ["--harness", "studio"],
    ["--model", "small"],
    ["--effort", "high"]
  ]) {
    assert.throws(() => options(...flags), /--harness .*--model/)
  }
  assert.throws(() => options(...pair, "--bots"), /--bots .*--harness/)
  assert.throws(() => options(...pair, "--tab", id), /New Chat .*--tab/)
  assert.throws(() => options(...pair, "--tab", "file:" + id), /New Chat .*--tab/)
  assert.throws(() => options(...pair, "--models"), /--palette .*--models/)
  assert.throws(() => options(...pair, "--draft-stdin"), /--palette .*--draft-stdin/)
})

test("the palette rejects other frame flows before reading their inputs", (t) => {
  const args = [...frameArgs(t), "--palette"]
  for (const [flag, ...values] of [
    ["--thread", id, "--bots"],
    ["--sidebar-drawer", "--size", "640x600"],
    ["--info", "--tab", id],
    ["--inspector", "--tab", id],
    ["--draft-stdin"],
    ["--attachment", "missing.png"],
    ["--models"],
    ["--preview", "--tab", "file:" + id],
    ["--lightbox"],
    ["--opening"],
    ["--worked", id, "--tab", id],
    ["--tools"],
    ["--above-bottom", "0", "--tab", id],
    ["--layout", "missing.json"]
  ]) {
    const options = () => frameOptions([...args, flag, ...values], local)
    assert.throws(options, new RegExp(`--palette .*${flag}`))
  }
})
