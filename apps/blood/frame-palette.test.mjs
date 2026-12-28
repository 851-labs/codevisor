import assert from "node:assert/strict"
import { test } from "node:test"

import { parseFrameArgs } from "../desktop/dev-settings.mjs"
import { frameData, frameOptions, frameWorktree } from "./frame.mjs"
import { botJumpRoute } from "./reader.mjs"

test("command activation routes allow only a single opaque selection id", () => {
  const id = "d2a21401-1403-49aa-a68a-a2273e3aca5a"
  assert.equal(botJumpRoute("@bot-jump:" + id), true)
  for (const value of [
    "",
    "bot:a",
    "raw",
    id.toUpperCase(),
    id + ":other",
    id + "\n",
    id + "/path",
    id.replace("-4", "-1")
  ])
    assert.equal(botJumpRoute("@bot-jump:" + value), false)
  assert.equal(botJumpRoute("other:" + id), false)
})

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

test("command frames can list local bot shortcuts without activating a conversation", async () => {
  const flags = plan("--worktree", "--palette", "--palette-query=Gard")
  const navigation = { workspaces: [], bot_access: true }
  const choices = {
    route: "@bot-choices",
    ok: true,
    bots: [{ id: "d2a21401-1403-49aa-a68a-a2273e3aca5a", name: "Garden", symbol: "leaf" }]
  }
  const requests = []
  const frame = await frameData(flags, navigation, async (key) => {
    requests.push(key)
    return choices
  })
  assert.deepEqual(requests, ["@bot-choices"])
  assert.deepEqual(frame.bot_choices, choices.bots)
  assert.equal(frame.bots, undefined)
  assert.deepEqual(navigation, { workspaces: [], bot_access: true })
})

test("Bots palette frames reuse loaded identities and request only their portrait pixels", async () => {
  const flags = plan("--worktree", "--bots", "--palette")
  const navigation = { workspaces: [], bot_access: true }
  const requests = []
  const row = { id: "garden", name: "Garden", symbol: "sparkles", side: 96 }
  const picture = { ...row, side: 36, figure: "rgba" }
  const frame = await frameData(flags, navigation, async (route) => {
    requests.push(route)
    if (route === "@bots") return { route, ok: true, bots: [row] }
    if (route === "@bot-portraits") return { route, ok: true, bots: [picture] }
    return { route, ok: true }
  })
  assert.deepEqual(requests, ["@bots", "bot:garden", "@bot-portraits"])
  assert.deepEqual(frame.bot_choices, [picture])
  assert.deepEqual(frame.bots.bots, [row])
})

test("command frames reject an unverified or oversized roster and never select a fallback", async () => {
  const flags = plan("--worktree", "--palette")
  const navigation = { workspaces: [], bot_access: true }
  const row = { id: "d2a21401-1403-49aa-a68a-a2273e3aca5a", name: "Garden" }
  for (const reply of [
    { route: "@bots", ok: true, bots: [row] },
    { route: "@bot-choices", ok: false, bots: [row] },
    { route: "@bot-choices", ok: true, bots: [{ ...row, archived: true }] },
    { route: "@bot-choices", ok: true, bots: [row, row] },
    { route: "@bot-choices", ok: true, bots: "hidden" },
    {
      route: "@bot-choices",
      ok: true,
      bots: Array.from({ length: 129 }, (_, i) => ({ ...row, id: "key-" + i }))
    }
  ])
    await assert.rejects(
      frameData(flags, navigation, async () => reply),
      /bot choices/i
    )
})
