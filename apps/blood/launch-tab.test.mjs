import assert from "node:assert/strict"
import { test } from "node:test"

import { openTab, selectedTab } from "./launch-tab.mjs"

const home = { id: "home" }
const file = { id: "file:p", kind: "file" }
const chat = { id: "side", kind: "chat" }
const workspace = { home, tabs: [file, chat] }
const navigation = { workspaces: [workspace] }
const options = { worktree: true, tab: file.id }

test("direct launches open one verified tab and allow empty files", async () => {
  for (const tab of [home, chat, file]) {
    const selected = selectedTab({ ...options, tab: tab.id }, navigation)
    const reply = tab === file ? { document: "" } : { lines: [] }
    const reads = []
    const actual = await openTab(selected, async (route) => {
      reads.push(route)
      return { route, ok: true, ...reply }
    })
    assert.deepEqual(reads, [tab.id])
    assert.deepEqual(actual, { route: tab.id, ok: true, ...reply })
  }
})

test("a tab id must identify a single active chat or file before opening", () => {
  assert.throws(() => selectedTab({ tab: file.id }, navigation), /worktree/)
  assert.throws(() => selectedTab({ ...options, tab: "gone" }, navigation), /one active/)
  assert.throws(() => selectedTab({ ...options, attachment: ["a"] }, navigation), /composer/)
  for (const workspaces of [
    [workspace, { tabs: [file] }],
    [workspace, { home: { id: file.id }, tabs: [] }],
    [{ tabs: [{ id: file.id, kind: "browser" }] }]
  ])
    assert.throws(() => selectedTab(options, { workspaces }), /one active/)
})

test("a reply must belong to the requested tab and match its kind", async () => {
  for (const [tab, reply] of [
    [file, { ok: true, route: chat.id, document: "Other" }],
    [file, { ok: false, route: file.id, document: "" }],
    [file, { ok: true, route: file.id, lines: [] }],
    [chat, { ok: true, route: chat.id, document: "File" }],
    [chat, null]
  ])
    await assert.rejects(
      openTab(tab, async () => reply),
      /unavailable/
    )
})
