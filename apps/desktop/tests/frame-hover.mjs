import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { frameInput, frameOptions } from "../dev-frame.mjs"

const local = { origin: "http://127.0.0.1:48923", pid: 27, bootId: "this-run" }
const pane = "aa7a394c-fe11-49c9-85c2-02d426d269fe"

function fixture(t, mode = "--worktree") {
  const dir = mkdtempSync(join(tmpdir(), "frame-hover-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const server = mode === "--settings" ? assert.fail : local
  return (...flags) => {
    const args = [mode, "--output", join(dir, "frame.png"), "--scale=2", ...flags]
    return JSON.parse(frameInput(frameOptions(args, server), {}, -1))
  }
}

test("one logical hover point applies across displays without changing the selected view", (t) => {
  const frame = fixture(t)
  for (const flags of [
    [],
    ["--tab", pane, "--info"],
    ["--tab", `file:${pane}`, "--new-tab=right"],
    ["--tab", `archive:${pane}`],
    ["--bots", "--palette", "--palette-query=side"],
    ["--projects"],
    ["--new-project"]
  ]) {
    const views = [...flags, "--variant=420x320@1x:dark"]
    const base = frame(...views)
    assert.equal(Object.hasOwn(base, "hover"), false)
    assert.deepEqual(frame("--hover", "109,207", ...views), { ...base, hover: { x: 109, y: 207 } })
  }
  assert.throws(() => frame("--hover=0,0", "--projects", "--tab", pane), /--projects .*--tab/)
})

test("hover uses half-open logical bounds for the base and every variant at either scale", (t) => {
  const frame = fixture(t)
  assert.deepEqual(frame("--hover=0,0").hover, { x: 0, y: 0 })
  assert.deepEqual(frame("--hover=1279,819").hover, { x: 1279, y: 819 })
  const variants = ["--variant=720x400@1x", "--variant=420x600@2x"]
  assert.deepEqual(frame(...variants, "--hover=419,399").hover, { x: 419, y: 399 })
  assert.throws(() => frame("--hover=1280,0"), /--hover.*1280x820/)
  assert.throws(() => frame("--hover=0,820"), /--hover.*1280x820/)
  assert.throws(() => frame(...variants, "--hover=420,0"), /--hover.*420x600/)
  assert.throws(() => frame(...variants, "--hover=0,400"), /--hover.*720x400/)
})

test("settings hover stays offline and keeps section and variant restrictions", (t) => {
  const frame = fixture(t, "--settings")
  const flags = ["--section=shortcuts", "--variant=780x560"]
  assert.deepEqual(frame(...flags, "--hover=779,559"), {
    ...frame(...flags),
    hover: { x: 779, y: 559 }
  })
  assert.throws(() => frame(...flags, "--hover=780,0"), /--hover.*780x560/)
  assert.throws(() => frame("--hover=0,0", "--tab", pane), /--settings .*--tab/)
})

const select = (...flags) => frameOptions(["--worktree", ...flags], assert.fail)

test("hover requires a single canonical pair without echoing private input", () => {
  for (const value of [
    "",
    "0",
    ",",
    "1,",
    ",2",
    "1,2,3",
    "1:2",
    "+1,2",
    "1,-0",
    "-1,2",
    "1,+2",
    "01,2",
    "1,00",
    "1.0,2",
    "1,2e0",
    "0x1,2",
    " 1,2",
    "1, 2",
    "1,2 ",
    "1,2\n",
    "１,2"
  ]) {
    assert.throws(() => select("--hover", value), /--hover X,Y/, JSON.stringify(value))
  }
  assert.throws(() => select("--hover"), /--hover X,Y/)
  assert.throws(() => select("--hover=1,2", "--hover", "1,2"), /--hover once/)
  assert.throws(
    () => select("--draft-stdin", "--hover=private"),
    (error) => {
      assert.match(error.message, /--hover X,Y/)
      assert.doesNotMatch(error.message, /private/)
      return true
    }
  )
})
