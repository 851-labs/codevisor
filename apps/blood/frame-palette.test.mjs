import assert from "node:assert/strict"
import { test } from "node:test"

import { parseFrameArgs } from "../desktop/dev-settings.mjs"
import { frameData, frameOptions, frameWorktree } from "./frame.mjs"

function plan(...args) {
  const { values, tokens } = parseFrameArgs({ args, options: frameOptions })
  return frameWorktree(values, tokens).frame
}

test("a palette query reaches the Blood frame unchanged without opening a route", async () => {
  const query = "  PrÉf e\u0301 🌿  "
  const flags = plan("--worktree", "--palette-query", query, "--palette")
  const navigation = { workspaces: [] }
  const frame = await frameData(flags, navigation, assert.fail)
  assert.equal(frame.palette, true)
  assert.equal(frame.palette_query, query)
  assert.deepEqual(navigation, { workspaces: [] })
})

test("Blood rejects invalid palette queries before preparing a worktree or reading a tab", async () => {
  const palette = ["--worktree", "--palette"]
  assert.throws(() => plan("--worktree", "--palette-query=x"), /--palette-query.*--palette/)
  assert.throws(() => plan("--palette", "--palette-query=x"), /--worktree/)
  assert.throws(() => plan("--settings", "--palette-query=x"), /--settings.*--palette-query/)
  assert.throws(() => plan(...palette, "--palette-query"), /--palette-query/)
  assert.throws(
    () => plan(...palette, "--palette-query=x", "--palette-query", "y"),
    /--palette-query once/
  )
  const invalid = [
    "",
    " \u00a0\ufeff",
    "é".repeat(128) + "x",
    "a\nb",
    "a\u0085b",
    "a\u2029b",
    "\ud800"
  ]
  for (const query of invalid)
    assert.throws(() => plan(...palette, "--palette-query", query), /--palette-query/)

  const flags = plan(...palette, "--tab=session")
  for (const value of [null, true, "x", [], [null], ["a", "b"]]) {
    const bad = { ...flags, "palette-query": value }
    await assert.rejects(frameData(bad, {}, assert.fail), /--palette-query/)
  }
})
