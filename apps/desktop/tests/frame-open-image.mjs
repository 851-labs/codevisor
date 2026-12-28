import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { frameInput, frameOptions } from "../dev-frame.mjs"

const local = { origin: "http://127.0.0.1:48923", pid: 27, bootId: "this-run" }
const id = "7267A7F6-83CF-485B-B134-E5C41B88DA77"
const anchor = `--tab=file:${id}`
const target = ["--worktree", anchor, "--open-image=paper.png"]

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "image-frame-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const output = join(directory, "frame.png")
  const options = (...flags) => frameOptions(["--worktree", "--output", output, ...flags], local)
  return { directory, output, options }
}

test("--open-image sends the untouched basename and one file anchor for every display", (t) => {
  const { directory, output, options } = fixture(t)
  const name = "Étude #2 + 🌱.WebP"
  const frame = options(
    "--open-image",
    name,
    "--tab",
    `file:${id}`,
    "--size=1440x900",
    "--scale=2",
    "--dark",
    "--hide-sidebar",
    "--inspector",
    "--timings",
    "--variant=640x520@1x:light",
    "--variant",
    "1100x700",
    "--no-build"
  )
  assert.equal(frame.build, false)
  assert.deepEqual(JSON.parse(frameInput(frame, {}, -1)), {
    port: 48923,
    pid: 27,
    bootId: "this-run",
    file: id,
    openImage: name,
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

test("--open-image counts UTF-8 bytes and leaves ordinary file frames alone", (t) => {
  const { options } = fixture(t)
  for (const name of ["a.PNG", "a.jPg", "a.JPEG", "a.webp", `${"é".repeat(125)}a.png`]) {
    const { spec } = options(anchor, `--open-image=${name}`)
    assert.equal(spec.openImage, name)
    assert.equal(spec.sidebar, true)
    assert.equal(spec.inspector, false)
  }
  assert.equal(options(anchor).spec.openImage, undefined)
})

test("--open-image rejects paths, hidden names, controls and invalid formats before lookup", () => {
  for (const name of [
    "",
    ".png",
    ".secret.jpg",
    " paper.png",
    "paper.jpg ",
    "\u00a0paper.png",
    "/absolute.png",
    "./paper.png",
    "../paper.png",
    "nested/paper.png",
    "nested\\paper.png",
    "drive:paper.png",
    "https://host/paper.png",
    "a\0.png",
    "a\n.png",
    "a\u0085.png",
    "a\u2028.png",
    "a\u202e.png",
    "a\ud800.png",
    "paper",
    "paper.png.gif",
    "paper.svg",
    `${"é".repeat(126)}.png`
  ]) {
    const args = ["--worktree", anchor, `--open-image=${name}`]
    assert.throws(() => frameOptions(args, assert.fail), /--open-image .*basename/)
  }
})

test("--open-image requires one worktree and one unambiguous file pane before lookup", () => {
  const image = "--open-image=paper.png"
  for (const [args, reason] of [
    [[anchor, image], /--worktree/],
    [["--worktree", image], /one --tab/],
    [[...target, "--worktree"], /--worktree once/],
    [[...target, anchor], /one --tab/],
    [[...target, `--tab=${id}`], /one --tab/],
    [[...target, "--open-image=second.jpg"], /--open-image once/],
    [[...target, "--inspector", "--inspector"], /--inspector once/],
    [["--worktree", `--tab=${id}`, image], /--tab file:/],
    [["--worktree", `--tab=archive:${id}`, image], /--open-image/]
  ]) {
    assert.throws(() => frameOptions(args, assert.fail), reason)
  }
  for (const file of ["", "a.png", id.replaceAll("-", ""), `${id} `, `{${id}}`, `${id}\n`]) {
    const args = ["--worktree", `--tab=file:${file}`, image]
    assert.throws(() => frameOptions(args, assert.fail), /UUID for --tab/)
  }
  assert.throws(() => frameOptions(target, undefined), /--worktree/)
  assert.throws(() => frameOptions(target, { ...local, origin: "https://host" }), /origin/)
})

test("--open-image rejects other actions and inputs before reading the worktree or stdin", () => {
  for (const flag of [
    `--split-with=file:${id}`,
    `--float-with=file:${id}`,
    "--new-tab=tab",
    "--side-chat=right",
    "--preview",
    "--go-to-line",
    "--find-stdin",
    "--draft-stdin",
    "--attachment=missing.png",
    "--opening",
    "--lightbox",
    "--palette",
    "--rename",
    "--bots",
    `--thread=${id}`,
    "--models",
    "--parameters",
    "--projects",
    `--project=${id}`,
    "--locations",
    "--harness=local",
    "--model=small",
    "--effort=high",
    `--worked=${id}`,
    "--tools",
    "--tool-result=1",
    "--above-bottom=0",
    "--sidebar-drawer",
    "--info",
    "--layout=missing.json"
  ]) {
    const name = flag.split("=")[0]
    assert.throws(
      () => frameOptions([...target, flag], assert.fail),
      new RegExp(`--open-image .*${name}`)
    )
  }
  assert.throws(
    () => frameOptions(["--settings", target[2]], assert.fail),
    /--settings .*--open-image/
  )
})
