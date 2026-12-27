import assert from "node:assert/strict"
import { test } from "node:test"

import { frameData } from "./frame.mjs"

const tab = { id: "session", kind: "chat", folder: "tree:1" }
const navigation = {
  workspaces: [{ home: tab, tabs: [{ id: "file:pane", kind: "file" }] }]
}
const values = { size: "1280x820", scale: "1" }

test("preview is limited to Markdown tabs, with explicit in-folder link selection", async () => {
  const options = { ...values, tab: tab.id, worktree: true, preview: true }
  await assert.rejects(frameData(options, navigation, assert.fail), /Markdown/)
  const md = { id: "file:md", kind: "file", format: "md", folder: "tree:1" }
  const listing = { workspaces: [{ tabs: [md] }] }
  const target = { id: "preview:7", kind: "file", folder: "tree:1" }
  const args = { ...options, tab: md.id, follow: "notes.txt" }
  const opened = []
  const open = (route) => {
    opened.push(route)
    return { route, ok: true, document: "Title", links: [{ href: args.follow, tab: target }] }
  }
  await assert.rejects(frameData({ ...args, preview: false }, listing, assert.fail), /preview/)
  const frame = await frameData(args, listing, open)
  assert.equal(frame.preview, true)
  assert.equal(frame.file.route, target.id)
  assert.deepEqual(opened, [md.id, target.id])
  target.folder = "tree:2"
  await assert.rejects(frameData(args, listing, open))
  assert.deepEqual(opened, [md.id, target.id, md.id])
})

test("read a fixed distance above the latest chat message", async () => {
  const opts = { ...values, worktree: true, tab: tab.id, "above-bottom": "140" }
  const frame = await frameData(opts, navigation, (route) => ({ route, ok: true }))
  assert.equal(frame.above_bottom, 140)
  for (const invalid of [
    { tab: undefined },
    { tab: "file:pane" },
    { follow: "Sample.md" },
    { "above-bottom": "4097" },
    { "above-bottom": "8e2" }
  ]) {
    await assert.rejects(
      frameData({ ...opts, ...invalid }, navigation, assert.fail),
      /chat tab|above-bottom/
    )
  }
})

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

test("following an explicit worktree link resolves only its scoped document", async () => {
  const opts = { ...values, worktree: true, tab: tab.id, follow: "Readme.md#L3" }
  const routes = []
  const target = { id: "file:doc", kind: "file", folder: tab.folder }
  const open = (route) => {
    routes.push(route)
    return route === tab.id
      ? { route, ok: true, links: [{ href: opts.follow, tab: target }] }
      : { route, ok: true, document: "Example" }
  }
  const frame = await frameData(opts, navigation, open)
  assert.equal(frame.file.route, target.id)
  assert.deepEqual(routes, [tab.id, target.id])
  routes.length = 0
  await assert.rejects(frameData({ ...opts, follow: "https://example.invalid/" }, navigation, open))
  target.folder = "tree:other"
  await assert.rejects(frameData(opts, navigation, open))
  assert.deepEqual(routes, [tab.id, tab.id])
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

test("a frame opens activity only when the chosen reply offers it", async () => {
  const opts = { ...values, worktree: true, tab: tab.id, worked: "turn" }
  const key = "work:session:turn:2"
  const routes = []
  const open = (route) => {
    routes.push(route)
    return route === tab.id
      ? { route, ok: true, lines: [{ user: false, detail: key }] }
      : { route, ok: true, steps: [] }
  }
  const frame = await frameData(opts, navigation, open)
  assert.equal(frame.activity.route, key)
  assert.deepEqual(routes, [tab.id, key])
  routes.length = 0
  await assert.rejects(frameData({ ...opts, worked: "another" }, navigation, open))
  assert.deepEqual(routes, [tab.id])
  await assert.rejects(frameData({ ...opts, follow: "guide.md" }, navigation, assert.fail))
  await assert.rejects(frameData({ ...values, tools: true }, navigation, assert.fail))
  await assert.rejects(frameData({ ...opts, tools: true }, navigation, open), /no grouped tools/)
  const expanded = await frameData({ ...opts, tools: true }, navigation, (route) => ({
    ...open(route),
    steps: [{ labels: [{ text: "Read the example skill" }] }]
  }))
  assert.equal(expanded.tools, true)
})

test("invalid dimensions and incomplete inspector options fail before reading", async () => {
  for (const size of ["419x820", "1280x300", "1280x820x2", "1024x1.5", "2561x1600"]) {
    await assert.rejects(frameData({ ...values, size }, navigation, assert.fail))
  }
  for (const flags of [{ scale: "3" }, { inspector: true }, { tab: tab.id }]) {
    await assert.rejects(frameData({ ...values, ...flags }, navigation, assert.fail))
  }
})
