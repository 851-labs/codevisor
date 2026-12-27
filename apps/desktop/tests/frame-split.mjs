import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { frameInput, frameOptions } from "../dev-frame.mjs"

const local = { origin: "http://127.0.0.1:48923", pid: 27, bootId: "this-run" }
const session = "aa7a394c-fe11-49c9-85c2-02d426d269fe"
const left = "67f2c34a-6787-4c08-8c84-e359878b078f"
const right = "7267A7F6-83CF-485B-B134-E5C41B88DA77"
const layouts = [
  ["--split-with", "splitWith"],
  ["--float-with", "floatWith"]
]

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "split-frame-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const output = join(directory, "frame.png")
  const args = ["--worktree", "--output", output]
  const options = (...flags) => frameOptions([...args, ...flags], local)
  return { directory, output, args, options }
}

for (const [mode, field] of layouts) {
  test(`${mode} shares a chat and file across display variants`, (t) => {
    checkChatVariants(t, mode, field)
  })
  test(`${mode} keeps both files in their roles with a docked inspector or drawer`, (t) => {
    checkFilePair(t, mode, field)
  })
  test(`${mode} requires one worktree, one primary and one distinct file pane UUID`, (t) => {
    checkTargets(t, mode)
  })
  test(`${mode} rejects competing content before loading the worktree or private inputs`, () => {
    checkConflicts(mode)
  })
}

function checkChatVariants(t, mode, field) {
  const { directory, output, options } = fixture(t)
  const frame = options(
    "--tab",
    session,
    `${mode}=file:${right}`,
    "--inspector",
    "--hide-sidebar",
    "--dark",
    "--scale=2",
    "--size=1440x900",
    "--variant=960x640@1x:light",
    "--variant",
    "1280x720",
    "--timings",
    "--no-build"
  )
  assert.equal(frame.build, false)
  assert.deepEqual(JSON.parse(frameInput(frame, {}, -1)), {
    port: 48923,
    pid: 27,
    bootId: "this-run",
    tab: session,
    [field]: right,
    tools: false,
    aboveBottom: 0,
    sidebar: false,
    inspector: true,
    dark: true,
    timings: true,
    width: 1440,
    height: 900,
    scale: 2,
    output,
    dimensions: {},
    variants: [
      {
        width: 960,
        height: 640,
        scale: 1,
        dark: false,
        output: join(directory, "frame-960x640-1x-light.png")
      },
      {
        width: 1280,
        height: 720,
        scale: 2,
        dark: true,
        output: join(directory, "frame-1280x720-2x-dark.png")
      }
    ]
  })
}

function checkFilePair(t, mode, field) {
  const { options } = fixture(t)
  const files = [mode, `file:${right}`, `--tab=file:${left}`]
  const frame = options(...files, "--size=640x520")
  const request = JSON.parse(frameInput(frame, {}, -1))
  assert.equal(request.file, left)
  assert.equal(request[field], right)
  assert.equal(request.tab, undefined)
  assert.equal(request.sidebar, true)
  assert.equal(request.preview, undefined)
  for (const flag of ["--size=959x640", "--variant=959x640@2x"]) {
    assert.equal(options(...files, "--inspector", flag).spec.inspector, true)
  }
}

function checkTargets(t, mode) {
  const { args, options } = fixture(t)
  const secondary = [mode, `file:${right}`]
  const chat = ["--tab", session, ...secondary]
  assert.throws(() => frameOptions([...args.slice(1), ...chat], local), /--worktree/)
  assert.throws(() => frameOptions([...args, ...chat], undefined), /--worktree/)
  assert.throws(() => options(...secondary), new RegExp(`${mode} requires one --tab`))
  assert.throws(() => options(...chat, "--tab", `file:${left}`), /one --tab/)
  assert.throws(() => options(...chat, `${mode}=file:${left}`), new RegExp(`${mode} once`))
  assert.throws(() => options(...chat, "--worktree"), /--worktree once/)
  assert.throws(
    () => frameOptions(["--worktree", "--tab", `archive:${left}`, ...secondary], assert.fail),
    new RegExp(`archive:.*${mode}`)
  )
  for (const tab of [right.toLowerCase(), `file:${right.toLowerCase()}`]) {
    assert.throws(() => options("--tab", tab, ...secondary), /distinct IDs/)
  }
  for (const tab of ["", "file:", "file:note.rs", `chat:${session}`, session.replaceAll("-", "")]) {
    assert.throws(() => options("--tab", tab, ...secondary), /UUID for --tab/)
  }
  for (const value of [
    "",
    right,
    `archive:${right}`,
    `chat:${session}`,
    "file:",
    "file:../note.rs",
    `file:${right.replaceAll("-", "")}`,
    `file:${right} `
  ]) {
    assert.throws(() => options("--tab", session, `${mode}=${value}`), new RegExp(mode))
  }
}

function checkConflicts(mode) {
  const secondary = [mode, `file:${right}`]
  for (const [flag, ...values] of [
    ["--palette"],
    ["--rename"],
    ["--find-stdin"],
    ["--go-to-line"],
    ["--preview"],
    ["--worked", session],
    ["--tools"],
    ["--tool-result", "1"],
    ["--above-bottom", "0"],
    ["--draft-stdin"],
    ["--attachment", "missing.png"],
    ["--opening"],
    ["--lightbox"],
    ["--bots"],
    ["--thread", session],
    ["--models"],
    ["--projects"],
    ["--parameters"],
    ["--locations"],
    ["--project", left],
    ["--harness", "studio"],
    ["--model", "small"],
    ["--effort", "high"],
    ["--sidebar-drawer"],
    ["--info"],
    ["--layout", "custom.json"]
  ]) {
    const fileMode = flag === "--preview" || flag === "--go-to-line"
    const primary = fileMode ? `file:${left}` : session
    const args = ["--worktree", "--tab", primary, ...secondary, flag, ...values]
    assert.throws(() => frameOptions(args, assert.fail), new RegExp(`${mode} .*${flag}`))
  }
  assert.throws(
    () => frameOptions(["--settings", ...secondary], assert.fail),
    new RegExp(`--settings .*${mode}`)
  )
}

test("--split-with and --float-with conflict even with distinct files", () => {
  const args = ["--worktree", "--tab", session, "--float-with", `file:${right}`]
  assert.throws(
    () => frameOptions([...args, "--split-with", `file:${left}`], assert.fail),
    /--split-with .*--float-with/
  )
})
