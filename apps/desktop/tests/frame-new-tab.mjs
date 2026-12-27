import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { frameInput, frameOptions } from "../dev-frame.mjs"

const local = { origin: "http://127.0.0.1:48923", pid: 27, bootId: "this-run" }
const session = "aa7a394c-fe11-49c9-85c2-02d426d269fe"
const file = "7267A7F6-83CF-485B-B134-E5C41B88DA77"

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "new-tab-frame-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const output = join(directory, "frame.png")
  const options = (...flags) => frameOptions(["--worktree", "--output", output, ...flags], local)
  return { directory, output, options }
}

test("a New Tab placement and its original chat or file travel with the base frame", (t) => {
  const { options } = fixture(t)
  for (const placement of ["tab", "right", "below"]) {
    const chat = options("--tab", session, `--new-tab=${placement}`)
    const source = options("--new-tab", placement, `--tab=file:${file}`)
    for (const [frame, tabId, fileId] of [
      [chat, session, undefined],
      [source, undefined, file]
    ]) {
      const request = JSON.parse(frameInput(frame, {}, -1))
      assert.equal(request.newTab, placement)
      assert.equal(request.tab, tabId)
      assert.equal(request.file, fileId)
      assert.equal(request.splitWith, undefined)
      assert.equal(request.sidebar, true)
      assert.equal(request.inspector, false)
    }
  }
})

test("New Tab shares one worktree and inspector request across display variants", (t) => {
  const { directory, output, options } = fixture(t)
  const frame = options(
    "--tab",
    `file:${file}`,
    "--new-tab",
    "below",
    "--hide-sidebar",
    "--inspector",
    "--size=1440x900",
    "--dark",
    "--scale=2",
    "--variant=640x520@1x:light",
    "--variant",
    "1100x700",
    "--timings",
    "--no-build"
  )
  assert.equal(frame.build, false)
  assert.deepEqual(JSON.parse(frameInput(frame, {}, -1)), {
    port: 48923,
    pid: 27,
    bootId: "this-run",
    file,
    newTab: "below",
    sidebar: false,
    inspector: true,
    tools: false,
    aboveBottom: 0,
    dark: true,
    timings: true,
    width: 1440,
    height: 900,
    scale: 2,
    output,
    dimensions: {},
    variants: [
      {
        width: 640,
        height: 520,
        scale: 1,
        dark: false,
        output: join(directory, "frame-640x520-1x-light.png")
      },
      {
        width: 1100,
        height: 700,
        scale: 2,
        dark: true,
        output: join(directory, "frame-1100x700-2x-dark.png")
      }
    ]
  })
})

function worktreeOptions(...flags) {
  return frameOptions(["--worktree", ...flags], local)
}

test("New Tab requires one worktree, one chat or file UUID and one placement", () => {
  const chat = ["--tab", session, "--new-tab", "tab"]
  assert.throws(() => frameOptions(chat, local), /--worktree/)
  assert.throws(() => frameOptions(["--worktree", ...chat], undefined), /--worktree/)
  assert.throws(() => worktreeOptions("--new-tab=right"), /--new-tab requires one --tab/)
  assert.throws(() => worktreeOptions(...chat, "--worktree"), /--worktree once/)
  assert.throws(() => worktreeOptions(...chat, `--tab=file:${file}`), /one --tab/)
  assert.throws(() => worktreeOptions(...chat, "--new-tab=below"), /--new-tab once/)
  assert.throws(() => worktreeOptions("--tab", session, "--new-tab"), /--new-tab/)
  assert.throws(() => worktreeOptions("--tab", `archive:${file}`, "--new-tab=right"), /--new-tab/)
  for (const value of ["", "left", "down", "RIGHT", "below ", `file:${file}`]) {
    assert.throws(() => worktreeOptions("--tab", session, `--new-tab=${value}`), /--new-tab/)
  }
  for (const tab of ["", "file:", "file:note.rs", `chat:${session}`, session.replaceAll("-", "")]) {
    assert.throws(() => worktreeOptions("--tab", tab, "--new-tab=tab"), /UUID for --tab/)
  }
})

test("New Tab rejects competing actions before looking up the worktree or reading input", () => {
  for (const [flag, ...args] of [
    ["--split-with", `file:${file}`],
    ["--preview"],
    ["--go-to-line"],
    ["--find-stdin"],
    ["--palette"],
    ["--rename"],
    ["--bots"],
    ["--thread", session],
    ["--draft-stdin"],
    ["--attachment", "missing.png"],
    ["--opening"],
    ["--lightbox"],
    ["--models"],
    ["--parameters"],
    ["--projects"],
    ["--project", session],
    ["--locations"],
    ["--harness", "studio"],
    ["--model", "small"],
    ["--effort", "high"],
    ["--worked", session],
    ["--tools"],
    ["--tool-result", "1"],
    ["--above-bottom", "0"],
    ["--sidebar-drawer"],
    ["--info"],
    ["--layout", "custom.json"]
  ]) {
    const fileOnly = flag === "--preview" || flag === "--go-to-line"
    const target = fileOnly ? `file:${file}` : session
    const request = ["--worktree", "--new-tab=right", "--tab", target, flag, ...args]
    assert.throws(() => frameOptions(request, assert.fail), new RegExp(`--new-tab .*${flag}`))
  }
  assert.throws(
    () => frameOptions(["--settings", "--new-tab=tab"], assert.fail),
    /--settings .*--new-tab/
  )
})
