import assert from "node:assert/strict"
import { test } from "node:test"

import { parseFrameArgs } from "../desktop/dev-settings.mjs"
import { sessionId } from "./delivery-fixture.mjs"
import { frameData, frameOptions, frameWorktree } from "./frame.mjs"

const fileId = "file:1B987EAC-4B57-4EE4-ADA9-FBF76A85DC12"
const selectedChat = ["--worktree", "--tab", sessionId]
const request = [...selectedChat, "--new-tab", "tab"]
const fileRequest = ["--worktree", "--tab=" + fileId, "--new-tab=below", "--inspector"]
const parse = (...args) => parseFrameArgs({ args, options: frameOptions })

function plan(...args) {
  const { values, tokens } = parse(...args)
  return frameWorktree(values, tokens)
}

function workspace() {
  return {
    id: "workspace",
    home: { id: sessionId, folder: "tree:0" },
    tabs: [{ id: fileId, kind: "file", folder: "tree:1" }]
  }
}

function filePage() {
  return {
    route: fileId,
    ok: true,
    document: "",
    document_id: "document:12",
    document_version: "ab".repeat(32),
    document_writable: false
  }
}

function reader(replies) {
  const reads = []
  function open(route) {
    reads.push(route)
    assert.ok(Object.hasOwn(replies, route), "Unexpected read of " + route)
    return replies[route]
  }
  return { open, reads }
}

test("tab and right preserve the selected home or side chat without a companion file", async () => {
  const { id, home } = workspace()
  const other = { id: "7e4efab9-07ad-4599-ac21-bc09d20ab5d4", folder: "tree:1" }
  for (const [mode, row] of [
    ["tab", { id, home, tabs: [] }],
    ["right", { id, home: other, tabs: [{ ...home, kind: "chat" }] }]
  ]) {
    const { frame, reportUpdates } = plan(
      ...selectedChat,
      "--new-tab",
      mode,
      "--size=1440x960",
      "--scale=2",
      "--dark",
      "--hide-sidebar",
      "--no-build",
      "--timings",
      "--output=chat.png"
    )
    const navigation = { workspaces: [row] }
    const page = { route: sessionId, ok: true, lines: [{ text: "Selected chat" }] }
    const before = structuredClone({ frame, navigation, page })
    const { open, reads } = reader({ [sessionId]: page })
    const data = await frameData(frame, navigation, open)

    assert.equal(reportUpdates, false)
    assert.deepEqual(reads, [sessionId])
    assert.deepEqual({ frame, navigation, page }, before)
    assert.deepEqual(data, {
      navigation,
      width: 1440,
      height: 960,
      scale: 2,
      dark: true,
      sidebar: false,
      page,
      new_tab: mode
    })
  }
})

test("below reads the selected empty file and its own inspector once", async () => {
  const { values } = parse(...fileRequest, "--variant=640x480", "--variant=900x600@2x:dark")
  const navigation = { workspaces: [workspace()] }
  const page = filePage()
  const folder = { route: "tree:1", ok: true, entries: [] }
  const { open, reads } = reader({ [fileId]: page, "tree:1": folder })
  const data = await frameData(values, navigation, open)

  assert.deepEqual(reads, [fileId, "tree:1"])
  assert.deepEqual(data, {
    navigation,
    width: 1280,
    height: 820,
    scale: 1,
    dark: false,
    sidebar: true,
    page,
    new_tab: "below",
    folder
  })
})

test("new tab requires one worktree, a UUID tab and one exact mode before setup", () => {
  assert.throws(() => plan("--tab", sessionId, "--new-tab=tab"), /--worktree once/)
  assert.throws(() => plan("--worktree", "--new-tab=tab"), /one --tab/)
  for (const tab of ["", "file:pane", fileId + "#L2", "archive:" + sessionId, "bot:" + sessionId])
    assert.throws(() => plan("--worktree", "--tab=" + tab, "--new-tab=tab"), /--tab.*UUID/)
  for (const mode of ["", "left", "Right", "below ", fileId])
    assert.throws(() => plan(...selectedChat, "--new-tab=" + mode), /--new-tab once/)

  for (const [extra, reason] of [
    [["--worktree"], /--worktree once/],
    [["--tab=" + fileId], /--tab once/],
    [["--new-tab=right"], /--new-tab once/],
    [["--inspector", "--inspector"], /--inspector once/],
    [["--scale=1", "--scale", "2"], /--scale once/]
  ])
    assert.throws(() => plan(...request, ...extra), reason)
})

test("frame data rejects multiple modes even without command line tokens", async () => {
  const { values } = parse(...request, "--new-tab=below")
  const navigation = { workspaces: [workspace()] }
  await assert.rejects(frameData(values, navigation, assert.fail), /--new-tab once/)
})

test("competing actions fail before worktree setup, stdin or route reads", async () => {
  const unread = {
    get isTTY() {
      return assert.fail("Unexpected stdin access")
    }
  }
  for (const option of [
    "--split-with=" + fileId,
    "--info",
    "--sidebar-drawer",
    "--palette",
    "--archive",
    "--bots",
    "--draft-stdin",
    "--find-stdin",
    "--go-to-line",
    "--preview",
    "--model=local",
    "--worked=turn"
  ]) {
    const { values, tokens } = parse(...request, option)
    const reason = new RegExp("--new-tab cannot be used with " + option.split("=")[0])
    assert.throws(() => frameWorktree(values, tokens), reason)
    await assert.rejects(frameData(values, {}, assert.fail, unread), reason)
  }
})

test("the selected tab must be stable, unambiguous and in one active local workspace", async () => {
  const { values } = parse(...request)
  const row = workspace()
  const { home } = row
  for (const change of [
    { temporary: true },
    { unsupported: true },
    { preview: true },
    { kind: "file" }
  ]) {
    const workspaces = [{ ...row, home: { ...home, ...change } }]
    await assert.rejects(frameData(values, { workspaces }, assert.fail), /one active chat or file/)
  }
  const alias = { ...home, id: sessionId.toUpperCase() }
  for (const [workspaces, reason] of [
    [[{ ...row, home: null }], /one active/],
    [[{ ...row, tabs: [{ ...home }] }], /one active/],
    [[{ ...row, tabs: [alias] }], /one active/],
    [[{ ...row, archived: true }], /tab is unavailable/],
    [[{ ...row, id: "" }], /active local workspace/],
    [[row, { id: row.id.toUpperCase(), tabs: [] }], /active local workspace/]
  ])
    await assert.rejects(frameData(values, { workspaces }, assert.fail), reason)

  for (const folder of [undefined, "preview:0", "tree:01", "tree:../path"]) {
    const workspaces = [{ ...row, home: { ...home, folder } }]
    await assert.rejects(frameData(values, { workspaces }, assert.fail), /active local workspace/)
  }
})

test("a file cannot occupy the workspace home slot", async () => {
  const { values } = parse(...fileRequest)
  const { id, tabs } = workspace()
  const workspaces = [{ id, home: tabs[0], tabs: [] }]
  await assert.rejects(frameData(values, { workspaces }, assert.fail), /active local workspace/)
})

test("stale or incomplete pages stop before the inspector is opened", async () => {
  const navigation = { workspaces: [workspace()] }
  const chat = { route: sessionId, ok: true, lines: [] }
  const file = filePage()
  for (const [args, page, reason] of [
    [[...request, "--inspector"], { ...chat, lines: undefined }, /chat is unavailable/],
    [[...request, "--inspector"], { ...chat, bot_scope: "bot" }, /tab is unavailable/],
    [fileRequest, { ...file, route: sessionId }, /tab is unavailable/],
    [fileRequest, { ...file, waiting: true }, /tab is unavailable/],
    [fileRequest, { ...file, archived: true }, /tab is unavailable/],
    [fileRequest, { ...file, document_id: "preview:1" }, /verified document/],
    [fileRequest, { ...file, document_version: "" }, /verified document/],
    [fileRequest, { ...file, document_writable: "false" }, /verified document/]
  ]) {
    const { values } = parse(...args)
    const { open, reads } = reader({ [values.tab]: page })
    await assert.rejects(frameData(values, navigation, open), reason)
    assert.deepEqual(reads, [values.tab])
  }
})

test("an inspector reply for a different checkout cannot be displayed", async () => {
  const { values } = parse(...fileRequest)
  const navigation = { workspaces: [workspace()] }
  const stale = { route: "tree:0", ok: true, entries: [] }
  const { open, reads } = reader({ [fileId]: filePage(), "tree:1": stale })
  await assert.rejects(frameData(values, navigation, open), /checkout is unavailable/)
  assert.deepEqual(reads, [fileId, "tree:1"])
})

test("a local side draft is captured without creating a session in any placement", async () => {
  for (const mode of ["tab", "right", "below"]) {
    const { frame } = plan(...selectedChat, "--side-chat", mode)
    const row = { ...workspace(), side_project: "project" }
    const navigation = { workspaces: [row] }
    const page = { route: sessionId, ok: true, lines: [] }
    const { open, reads } = reader({ [sessionId]: page })
    const result = await frameData(frame, navigation, open)
    assert.equal(result.new_tab, mode)
    assert.equal(result.side_chat, true)
    assert.deepEqual(reads, [sessionId])
    assert.equal(navigation.workspaces[0].tabs.length, 1)
  }
})

test("side draft capture rejects ambiguous selectors and an unverified checkout before reads", async () => {
  assert.throws(() => plan(...request, "--side-chat", "tab"))
  assert.throws(() => plan(...selectedChat, "--side-chat", "right", "--side-chat", "tab"))
  assert.throws(() => plan(...selectedChat, "--side-chat", "down"))
  for (const row of [workspace(), { ...workspace(), home: undefined, side_project: "project" }]) {
    const { frame } = plan("--worktree", "--tab", fileId, "--side-chat", "right")
    await assert.rejects(
      frameData(frame, { workspaces: [row] }, assert.fail),
      /active local workspace/
    )
  }
})
