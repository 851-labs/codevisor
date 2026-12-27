import assert from "node:assert/strict"
import { test } from "node:test"
import { parseArgs } from "node:util"

import { parseFrameArgs } from "../desktop/dev-settings.mjs"
import { frameData, frameOptions, frameWorktree } from "./frame.mjs"
import { activityRoute } from "./reader.mjs"

const home = { id: "session", kind: "chat", folder: "tree:1" }
const navigation = { workspaces: [{ home, tabs: [] }] }
const values = { tab: home.id, scale: "1", worked: "turn", worktree: true, tools: true }
const parent = "work:session:turn:2"
const first = parent + ":0:" + "a".repeat(64)
const later = parent + ":8:" + "b".repeat(64)

function fixture() {
  const calls = []
  const turn = {
    route: parent,
    ok: true,
    steps: [
      { labels: [{ text: "First", result: first }, { text: "Unavailable" }] },
      { kind: "commentary", text: "A note" },
      { result: parent + ":7:" + "c".repeat(64) },
      { labels: [{ text: "Later", result: later }] }
    ]
  }
  const reply = { route: later, ok: true, output: "saved text\n", truncated: true }
  function open(route) {
    calls.push(route)
    if (route === home.id) return { route, ok: true, lines: [{ user: false, detail: parent }] }
    if (route === parent) return turn
    assert.equal(route, later)
    return reply
  }
  return { calls, turn, reply, open }
}

test("group expansion omits all output unless one child was requested", async () => {
  const { open, calls } = fixture()
  const grouped = await frameData(values, navigation, open)
  assert.deepEqual(calls, [home.id, parent])
  assert.equal(grouped.tool_result, undefined)
  assert.ok(!JSON.stringify(grouped).includes("saved text"))
})

test("child positions include unavailable siblings and skip standalone calls and commentary", async () => {
  const { open, calls, reply } = fixture()
  const args = ["--worktree", "--tab=session", "--worked=turn", "--tools", "--tool-result=3"]
  const opts = parseArgs({ options: frameOptions, args }).values
  const frame = await frameData({ ...values, ...opts }, navigation, open)
  assert.deepEqual(calls, [home.id, parent, later])
  assert.deepEqual(frame.tool_result, reply)
})

test("an absent or ambiguous tool must never open a sibling instead", async () => {
  for (const selected of ["2", "4", "64"]) {
    const { open, calls } = fixture()
    await assert.rejects(frameData({ ...values, "tool-result": [selected] }, navigation, open))
    assert.deepEqual(calls, [home.id, parent])
  }
  for (const invalid of [later, "work:other:turn:2:1:" + "a".repeat(64), parent + ":other"]) {
    const { open, calls, turn } = fixture()
    turn.steps[0].labels[0].result = invalid
    await assert.rejects(frameData({ ...values, "tool-result": ["1"] }, navigation, open))
    assert.deepEqual(calls, [home.id, parent])
  }
})

test("the prepared frame cannot display a different, missing, failed or oversized reply", async () => {
  for (const patch of [
    { route: first },
    { output: "" },
    { ok: false },
    { output: "🐦".repeat(2049) }
  ]) {
    const { open, reply } = fixture()
    Object.assign(reply, patch)
    await assert.rejects(frameData({ ...values, "tool-result": ["3"] }, navigation, open))
  }
})

test("bad result selectors fail before opening a tab", async () => {
  for (const selected of [["1", "2"], ["0"], ["-1"], ["01"], ["2.5"], ["65"], [""]]) {
    await assert.rejects(
      frameData({ ...values, "tool-result": selected }, navigation, assert.fail),
      /--tool-result/
    )
  }
  for (const flag of ["tab", "worktree", "tools", "worked"]) {
    await assert.rejects(
      frameData({ ...values, [flag]: undefined, "tool-result": ["1"] }, navigation, assert.fail),
      /--tool-result/
    )
  }
})

test("the reader admits only complete activity keys and result tickets", () => {
  assert.ok(activityRoute(parent))
  assert.ok(activityRoute(first))
  assert.ok(activityRoute(later))
  for (const route of [
    parent + ":0",
    first + ":extra",
    "work:../a:turn:2",
    first.toUpperCase(),
    later.slice(0, -1),
    "work:chat:turn:1:1:" + "A".repeat(64)
  ]) {
    assert.equal(activityRoute(route), false)
  }
})

test("the launcher rejects conflicting selectors before opening the worktree", () => {
  for (const extra of [
    "--worked=turn",
    "--tools",
    "--tool-result=1",
    "--palette",
    "--find-stdin",
    "--follow=another",
    "--worktree",
    "--bots"
  ]) {
    const args = [
      "--worktree",
      "--tab=session",
      "--worked=turn",
      "--tools",
      "--tool-result=3",
      extra
    ]
    const parsed = parseFrameArgs({ args, options: frameOptions })
    assert.throws(() => frameWorktree(parsed.values, parsed.tokens), /--tool-result|Use --/)
  }
})
