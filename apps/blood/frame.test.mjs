import assert from "node:assert/strict"
import { test } from "node:test"

import { frameData } from "./frame.mjs"

const tab = { id: "session", kind: "chat", folder: "tree:1" }
const navigation = {
  workspaces: [{ home: tab, tabs: [{ id: "file:pane", kind: "file" }] }]
}
const values = { size: "1280x820", scale: "1" }

test("New Chat renders at a chosen scale without querying a machine", async () => {
  const frame = await frameData({ ...values, scale: "2" }, navigation, assert.fail)
  assert.deepEqual(frame, { navigation, width: 1280, height: 820, scale: 2, sidebar: true })
})

test("the inspector follows the active chat in the frame", async () => {
  const routes = []
  const opts = { ...values, worktree: true, tab: tab.id, inspector: true, "hide-sidebar": true }
  const frame = await frameData(opts, navigation, (route) => {
    routes.push(route)
    return { route, ok: true }
  })
  assert.deepEqual(routes, ["session", "tree:1"])
  assert.equal(frame.page.route, "session")
  assert.equal(frame.folder.route, "tree:1")
  assert.equal(frame.sidebar, false)
})

test("unknown and ambiguous tabs cannot cause a document read", async () => {
  const opts = { ...values, worktree: true, tab: "other" }
  await assert.rejects(frameData(opts, navigation, assert.fail), /active chat or file/)
  const duplicate = { workspaces: [{ home: tab, tabs: [tab] }] }
  opts.tab = tab.id
  await assert.rejects(frameData(opts, duplicate, assert.fail), /active chat or file/)
})

test("a stale page cannot silently replace the requested tab", async () => {
  const opts = { ...values, worktree: true, tab: "file:pane" }
  await assert.rejects(
    frameData(opts, navigation, () => ({ route: tab.id, ok: true })),
    /tab is unavailable/
  )
})

test("invalid dimensions and incomplete inspector options fail before reading", async () => {
  for (const size of ["419x820", "1280x300", "1280x820x2", "1024x1.5", "2561x1600"]) {
    await assert.rejects(frameData({ ...values, size }, navigation, assert.fail))
  }
  for (const flags of [{ scale: "3" }, { inspector: true }, { tab: tab.id }]) {
    await assert.rejects(frameData({ ...values, ...flags }, navigation, assert.fail))
  }
})
