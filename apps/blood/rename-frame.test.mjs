import assert from "node:assert/strict"
import { test } from "node:test"
import { parseArgs } from "node:util"

import { frameData, frameOptions, renderFrame } from "./frame.mjs"

const workspaces = [
  {
    name: "Plant",
    id: "p",
    rename: true,
    home: { id: "home" },
    tabs: [{ id: "file:index", kind: "file" }]
  }
]
function args(...flags) {
  const options = { ...frameOptions, "no-build": { type: "boolean" } }
  return parseArgs({ args: ["--worktree", "--rename", ...flags], options }).values
}

test("rename frames open only the requested workspace tab and retain the display options", async () => {
  for (const page of [
    { route: "home", ok: true, lines: [] },
    { route: "file:index", ok: true, document: "" }
  ]) {
    const reads = []
    const values = args(
      "--tab",
      page.route,
      "--size",
      "440x360",
      "--scale",
      "2",
      "--dark",
      "--hide-sidebar",
      "--no-build"
    )
    const data = await frameData(values, { workspaces }, (route) => {
      reads.push(route)
      return page
    })
    assert.deepEqual(reads, [page.route])
    assert.deepEqual(data, {
      width: 440,
      height: 360,
      scale: 2,
      dark: true,
      sidebar: false,
      rename: true,
      page,
      navigation: { workspaces }
    })
  }
})

test("rename frames reject missing or ambiguous targets, unsupported rows and competing overlays before opening tabs", async () => {
  const options = args("--tab", "home")
  for (const flags of [
    args(),
    { ...options, worktree: undefined },
    ...[
      "--worktree",
      "--rename",
      "--draft-stdin",
      "--models",
      "--inspector",
      "--info",
      "--preview",
      "--palette",
      "--sidebar-drawer",
      "--bots"
    ].map((flag) => args("--tab", "home", flag))
  ]) {
    await assert.rejects(frameData(flags, { workspaces }, assert.fail), /--rename/)
  }
  await assert.rejects(
    frameData(options, { workspaces: [{ ...workspaces[0], rename: false }] }, assert.fail),
    /cannot be renamed/
  )
  await assert.rejects(
    frameData(options, { workspaces: [...workspaces, ...workspaces] }, assert.fail),
    /one active/
  )
})

test("duplicate --tab values cannot silently retarget the rename dialog", async (t) => {
  const original = process.argv
  t.after(() => {
    process.argv = original
  })
  process.argv = [
    ...original.slice(0, 2),
    "frame",
    "--worktree",
    "--rename",
    "--tab",
    "home",
    "--tab=file:index"
  ]
  await assert.rejects(
    renderFrame(
      "",
      "",
      args("--tab", "home", "--tab=file:index"),
      { workspaces },
      { open: assert.fail }
    ),
    /one --tab/
  )
})
