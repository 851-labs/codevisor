import assert from "node:assert/strict"
import { test } from "node:test"

import { parseFrameArgs } from "../desktop/dev-settings.mjs"
import { frameData, frameOptions, frameWorktree } from "./frame.mjs"

function plan(...args) {
  const { values, tokens } = parseFrameArgs({ args, options: frameOptions })
  return frameWorktree(values, tokens).frame
}

test("offline hover includes the origin and the last logical point at either scale", async () => {
  const navigation = { workspaces: [] }
  for (const scale of ["1", "2"]) {
    const flags = ["--size=420x320", "--scale", scale]
    const origin = await frameData(plan(...flags, "--hover", "0,0"), navigation, assert.fail)
    const edge = await frameData(plan(...flags, "--hover=419,319"), navigation, assert.fail)
    assert.deepEqual(origin.hover, { x: 0, y: 0 })
    assert.deepEqual(edge.hover, { x: 419, y: 319 })
    assert.throws(() => plan(...flags, "--hover=420,0"), /--hover.*420x320/)
    assert.throws(() => plan(...flags, "--hover=0,320"), /--hover.*420x320/)
  }
})

test("hover preserves overlay selectors without requesting additional data", async () => {
  const navigation = { workspaces: [], project_access: true }
  const flags = ["--worktree", "--hover", "109,207"]
  const palette = plan(...flags, "--palette", "--palette-query=Settings")
  const frame = await frameData(palette, navigation, assert.fail)
  assert.deepEqual(frame.hover, { x: 109, y: 207 })
  assert.equal(frame.palette, true)
  assert.equal(frame.palette_query, "Settings")

  const project = await frameData(plan(...flags, "--new-project"), navigation, assert.fail)
  assert.deepEqual(project.hover, { x: 109, y: 207 })
  assert.equal(project.new_project, true)
  assert.throws(() => plan(...flags, "--new-project", "--palette"), /--new-project.*--palette/)
})

test("hover requires exactly one pair of canonical unsigned decimal integers", () => {
  assert.throws(() => plan("--hover"), /--hover/)
  assert.throws(() => plan("--hover", "0,0", "--hover=0,0"), /--hover once/)
  for (const point of [
    "",
    "0",
    ",0",
    "0,",
    "1,2,3",
    "1x2",
    "01,2",
    "1,00",
    "-0,1",
    "1,-2",
    "+1,0",
    "1,+2",
    " 1,2",
    "1, 2",
    "1,2 ",
    "1,2\n",
    "0.5,1",
    "1,2.0",
    "1e2,0",
    "0,0x10",
    "１,2",
    "NaN,0"
  ]) {
    assert.throws(() => plan("--hover=" + point), /--hover X,Y/, JSON.stringify(point))
  }
})

test("invalid hover stops packet preparation before a tab read", async () => {
  const values = plan("--worktree", "--tab=chat")
  const navigation = { workspaces: [{ home: { id: "chat" }, tabs: [] }] }
  for (const hover of [
    null,
    "1,2",
    [],
    [1],
    ["1,2", "3,4"],
    ["1280,0"],
    ["0,820"],
    ["9".repeat(400) + ",0"]
  ]) {
    await assert.rejects(frameData({ ...values, hover }, navigation, assert.fail), /--hover/)
  }
})

test("settings hover stays offline and respects the smaller viewport", async () => {
  const flags = ["--settings", "--section", "shortcuts", "--output", "sample-hover.png"]
  const navigation = { checkout: "test" }
  const settings = await frameData(plan(...flags, "--hover=899,611"), navigation, assert.fail)
  assert.equal(settings.settings, true)
  assert.equal(settings.section, "shortcuts")
  assert.deepEqual(settings.hover, { x: 899, y: 611 })
  assert.throws(() => plan(...flags, "--hover=900,0"), /--hover.*900x612/)
  assert.throws(
    () => plan(...flags, "--hover=50,560", "--variant=780x560@2x:dark"),
    /--hover.*780x560/
  )
  assert.throws(() => plan(...flags, "--hover=0,0", "--worktree"), /--settings .*--worktree/)
})
