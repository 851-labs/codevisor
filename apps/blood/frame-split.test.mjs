import assert from "node:assert/strict"
import fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { join, resolve } from "node:path"
import { test } from "node:test"

import { parseFrameArgs } from "../desktop/dev-settings.mjs"
import { chat, createdAt, sessionId } from "./delivery-fixture.mjs"
import { frameData, frameOptions, frameWorktree, renderFrame } from "./frame.mjs"
import { Inspector } from "./inspector.mjs"
import { launchPacket } from "./typography.mjs"
import { projectNavigation } from "./workspaces.mjs"

const source = "file:10ccb419-a5b8-4484-a5d4-59f62f387be0"
const guide = "file:3D22A6B0-4A03-4B11-9A56-762224C4F867"
const selectedChat = ["--worktree", "--tab", sessionId]
const request = [...selectedChat, "--split-with", guide]
const layouts = Object.entries({
  "--split-with": {},
  "--float-with": { floating: true }
})
const parse = (...args) => parseFrameArgs({ args, options: frameOptions })

function plan(...args) {
  const { values, tokens } = parse(...args)
  return frameWorktree(values, tokens)
}

function variantPlan(t, ...args) {
  const directory = resolve("frames")
  const stat = t.mock.method(fs, "lstatSync", (path) => {
    return path === directory ? { isDirectory: () => true } : undefined
  })
  try {
    syncBuiltinESMExports()
    return plan(...args, "--output", join(directory, "split.png"))
  } finally {
    stat.mock.restore()
    syncBuiltinESMExports()
  }
}

function listing() {
  const root = resolve("split-project")
  const { navigation } = chat(root)
  const pane = {
    workspaceId: "workspace",
    providerId: "codevisor",
    resourceKind: "file",
    paneType: "file",
    createdAt
  }
  navigation.panes.push(
    { ...pane, id: source.slice(5), resourceId: join(root, "app.js") },
    { ...pane, id: guide.slice(5), resourceId: join(root, "guide.md") }
  )
  return navigation
}

function view(data = listing()) {
  const { routes, ...navigation } = projectNavigation({ id: "local" }, data)
  const inspector = new Inspector([], new Map())
  inspector.register(navigation.workspaces, routes)
  return navigation
}

function reader(navigation) {
  const root = navigation.workspaces[0].tabs.find((tab) => tab.id === guide).folder
  const page = { route: sessionId, ok: true, lines: [{ user: true, text: "Check the guide" }] }
  const file = {
    route: source,
    ok: true,
    document: "",
    document_id: "document:19",
    document_version: "01".repeat(32),
    document_writable: true
  }
  const split = {
    route: guide,
    ok: true,
    document: "[Source](app.js)",
    document_id: "document:27",
    document_version: "ab".repeat(32),
    document_writable: false,
    links: [{ href: "app.js", tab: { id: source, kind: "file", title: "app.js", folder: root } }]
  }
  const folder = { route: root, ok: true, entries: [{ id: source, title: "app.js", kind: "file" }] }
  const replies = new Map([page, file, split, folder].map((reply) => [reply.route, reply]))
  const reads = []
  function open(route) {
    reads.push(route)
    assert.ok(replies.has(route), "Unexpected route " + route)
    return structuredClone(replies.get(route))
  }
  return { page, file, split, folder, open, reads }
}

for (const [mode, fields] of layouts) {
  test(`${mode} sends the selected chat, full file reply and shared inspector`, () =>
    checkChat(mode, fields))
  test(`${mode} allows repeated variants and an empty primary file`, (t) =>
    checkFiles(t, mode, fields))
  test(`${mode} requires a worktree and two distinct UUID routes`, () => checkTargets(mode))
  test(`${mode} rejects duplicate options even with mixed syntax`, () => checkDuplicates(mode))
  test(`${mode} rejects conflicts before setup, input or route reads`, () => checkConflicts(mode))
  test(`${mode} verifies the identity and version of both files`, () => checkDocuments(mode))
}

async function checkChat(mode, fields) {
  const { frame, reportUpdates } = plan(
    ...selectedChat,
    mode,
    guide,
    "--size=1440x960",
    "--scale=2",
    "--dark",
    "--hide-sidebar",
    "--inspector",
    "--timings",
    "--no-build",
    "--output=split.png"
  )
  const navigation = view()
  const before = structuredClone(navigation)
  const { page, split, folder, open, reads } = reader(navigation)
  const data = await frameData(frame, navigation, open)

  assert.equal(reportUpdates, false)
  assert.deepEqual(reads, [sessionId, guide, folder.route])
  assert.deepEqual(JSON.parse(launchPacket(data, "")), {
    navigation: before,
    width: 1440,
    height: 960,
    scale: 2,
    dark: true,
    sidebar: false,
    page,
    split,
    ...fields,
    folder,
    metal: ""
  })
}

async function checkFiles(t, mode, fields) {
  const data = listing()
  data.panes = data.panes.filter((pane) => pane.paneType === "file")
  const navigation = view(data)
  const { file, split, open, reads } = reader(navigation)
  const { frame: values, reportUpdates } = variantPlan(
    t,
    "--worktree",
    "--tab=" + source,
    mode + "=" + guide,
    "--size=640x480",
    "--variant=960x640",
    "--variant=1440x900@2x:dark"
  )
  const frame = await frameData(values, navigation, open)

  assert.equal(reportUpdates, true)
  assert.deepEqual(reads, [source, guide])
  assert.deepEqual(frame.page, file)
  assert.deepEqual(frame.split, split)
  assert.equal(frame.floating, fields.floating)
  assert.equal(frame.folder, undefined)
}

test("a side chat remains selected and an empty right-hand file stays open", async () => {
  const navigation = view()
  const row = navigation.workspaces[0]
  row.tabs.push({ ...row.home, kind: "chat" })
  row.home = { ...row.home, id: "070910b2-f6be-4c63-a271-386563ae879b" }
  const { page, file, open, reads } = reader(navigation)
  const { values } = parse("--worktree", "--tab", sessionId, "--split-with", source)
  const frame = await frameData(values, navigation, open)

  assert.deepEqual(reads, [sessionId, source])
  assert.deepEqual(frame.page, page)
  assert.deepEqual(frame.split, file)
})

function checkTargets(mode) {
  const target = [mode, guide]
  assert.throws(() => plan("--tab", sessionId, ...target), /--worktree/)
  assert.throws(() => plan("--worktree", ...target), /one --tab/)
  for (const route of [
    "",
    "file:pane",
    "file:" + guide,
    guide + "#L7",
    "archive:" + sessionId,
    "bot:" + sessionId,
    "tree:0",
    "preview:3",
    "https://example.invalid/file",
    "../notes.md"
  ]) {
    assert.throws(() => plan("--worktree", "--tab=" + route, ...target), /--tab.*UUID/)
    const companion = mode + "=" + route
    assert.throws(() => plan(...selectedChat, companion), /file:.*UUID/)
  }
  assert.throws(() => plan("--worktree", "--tab", source, mode, sessionId), /file:.*UUID/)
  for (const route of [guide, guide.toLowerCase()])
    assert.throws(() => plan("--worktree", "--tab", route, ...target), /distinct/)
}

async function checkDuplicates(mode) {
  const args = [...selectedChat, mode, guide]
  for (const [extra, reason] of [
    [["--worktree"], /--worktree once/],
    [["--tab=" + source], /--tab once/],
    [["--inspector", "--inspector"], /--inspector once/],
    [["--scale=1", "--scale", "2"], /--scale once/]
  ])
    assert.throws(() => plan(...args, ...extra), reason)

  await rejectBeforeReads([...args, mode + "=" + source], new RegExp(mode + " once"))
}

async function rejectBeforeReads(args, reason) {
  const { values, tokens } = parse(...args)
  const unread = {
    get isTTY() {
      return assert.fail("Unexpected stdin access")
    }
  }
  assert.throws(() => frameWorktree(values, tokens), reason)
  await assert.rejects(frameData(values, {}, assert.fail, unread), reason)
}

test("a floating file excludes splits and new tab layouts", async () => {
  const args = [...selectedChat, "--float-with", guide]
  for (const option of ["--split-with=" + source, "--new-tab=right", "--side-chat=below"]) {
    const reason = new RegExp(option.split("=")[0] + " .*--float-with")
    await rejectBeforeReads([...args, option], reason)
  }
})

async function checkConflicts(mode) {
  const args = [...selectedChat, mode, guide]
  for (const option of [
    "--projects",
    "--project=" + sessionId,
    "--locations",
    "--palette",
    "--rename",
    "--updates",
    "--archive",
    "--bots",
    "--thread=" + sessionId,
    "--sidebar-drawer",
    "--info",
    "--harnesses",
    "--harness=local",
    "--models",
    "--model=test",
    "--parameters",
    "--effort=high",
    "--opening",
    "--draft-stdin",
    "--find-stdin",
    "--go-to-line",
    "--attachment=example.png",
    "--lightbox",
    "--preview",
    "--follow=app.js",
    "--worked=turn",
    "--above-bottom=0",
    "--tools",
    "--tool-result=1"
  ]) {
    const reason = new RegExp(mode + " .*" + option.split("=")[0])
    await rejectBeforeReads([...args, option], reason)
  }
  for (const option of ["--settings", "--snapshot", "--locate", "--layout=frame.json", "--live"])
    assert.throws(() => plan(...args, option), new RegExp(option.split("=")[0]))
}

test("rendering a split requires a worktree verifier even with navigation data", async () => {
  const { values } = parse(...request)
  const navigation = view()
  for (const verify of [undefined, true]) {
    const client = { open: assert.fail, verify }
    await assert.rejects(renderFrame("", "", values, navigation, client), /verified/)
  }
})

async function rejectSelection(navigation, reason) {
  for (const [mode] of layouts) {
    const { values } = parse(...selectedChat, mode, guide)
    await assert.rejects(frameData(values, navigation, assert.fail), reason)
  }
}

test("missing, archived and foreign panes never trigger a read of the other tab", async () => {
  const changes = [
    { providerId: "external" },
    { resourceServerId: "remote" },
    { workspaceId: "elsewhere" }
  ]
  for (const id of ["pane", guide.slice(5)]) {
    for (const change of changes) {
      const data = listing()
      Object.assign(
        data.panes.find((entry) => entry.id === id),
        change
      )
      await rejectSelection(view(data), /one active/)
    }
  }
  const archived = listing()
  archived.sessions[0].isArchived = true
  await rejectSelection(view(archived), /one active/)
  const bot = listing()
  bot.projects[0].isBot = true
  await rejectSelection(view(bot), /one active/)
})

test("the tabs must share a verified checkout even when no inspector was requested", async () => {
  const unverified = listing()
  unverified.sessions[0].cwd = resolve("another-location")
  await rejectSelection(view(unverified), /same active local workspace and checkout/)

  const other = listing()
  const checkout = { ...other.checkouts[0], id: "other", path: resolve("another-checkout") }
  other.checkouts.push(checkout)
  const pane = other.panes.find((entry) => entry.id === guide.slice(5))
  pane.resourceId = join(checkout.path, "guide.md")
  await rejectSelection(view(other), /same active local workspace and checkout/)

  const ambiguous = listing()
  ambiguous.checkouts.push({ ...ambiguous.checkouts[0], id: "duplicate" })
  await rejectSelection(view(ambiguous), /one active/)
})

test("an identical folder cannot substitute for a single active workspace", async () => {
  const { workspaces } = view()
  const [row] = workspaces
  const other = { ...row, id: "elsewhere", home: null }
  const invalid = [
    [{ ...row, archived: true }],
    [{ ...row, id: "" }],
    [{ ...row, tabs: [] }, other],
    [row, { ...other, id: row.id.toUpperCase(), tabs: [] }]
  ]
  for (const rows of invalid)
    await rejectSelection({ workspaces: rows }, /unavailable|same active local workspace/)
})

test("ambiguous, mismatched or temporary selections fail before either tab is opened", async () => {
  const [row] = view().workspaces
  const { home } = row
  const file = row.tabs.find((tab) => tab.id === guide)
  for (const change of [
    { tabs: [home, file] },
    { tabs: [file, { ...file }] },
    { tabs: [file, { ...file, id: guide.toLowerCase() }] },
    { tabs: [{ ...file, id: guide.toLowerCase() }] },
    { tabs: [{ ...file, kind: "chat" }] },
    { tabs: [{ ...file, temporary: true }] },
    { tabs: [{ ...file, unsupported: true }] },
    { tabs: [{ ...file, preview: true }] },
    { home: { ...home, kind: "file" } },
    { home: { ...home, kind: "terminal" } }
  ])
    await rejectSelection({ workspaces: [{ ...row, ...change }] }, /one active/)

  for (const folder of [undefined, "", "preview:1", "tree:../a", "@models"]) {
    const workspace = { ...row, home: { ...home, folder }, tabs: [{ ...file, folder }] }
    await rejectSelection({ workspaces: [workspace] }, /same active local workspace/)
  }
})

test("a stale or incomplete page aborts the split before any subsequent reads", async () => {
  const { values } = parse(...request, "--inspector")
  const navigation = view()
  const expected = {
    page: [sessionId],
    split: [sessionId, guide],
    folder: [sessionId, guide, navigation.workspaces[0].home.folder]
  }
  for (const [side, change] of [
    ["page", { ok: false }],
    ["page", { route: source }],
    ["page", { document: "" }],
    ["page", { lines: undefined }],
    ["page", { bot_scope: "bot" }],
    ["split", { ok: false }],
    ["split", { route: source }],
    ["split", { document: undefined }],
    ["split", { waiting: true }],
    ["split", { archived: true }],
    ["folder", { waiting: true }],
    ["folder", { route: "tree:123" }]
  ]) {
    const fixture = reader(navigation)
    Object.assign(fixture[side], change)
    await assert.rejects(frameData(values, navigation, fixture.open), /unavailable/)
    assert.deepEqual(fixture.reads, expected[side])
  }
})

test("a failed live file read cannot fall back to another tab", async () => {
  const { values } = parse(...request, "--inspector")
  const navigation = view()
  const { page } = reader(navigation)
  const missing = new Error("Workspace tab no longer available")
  const reads = []
  async function open(route) {
    reads.push(route)
    if (route === sessionId) return page
    if (route === guide) throw missing
    throw new Error("Unexpected fallback read")
  }

  await assert.rejects(frameData(values, navigation, open), (error) => error === missing)
  assert.deepEqual(reads, [sessionId, guide])
})

async function checkDocuments(mode) {
  const { values } = parse("--worktree", "--tab", source, mode, guide)
  const navigation = view()
  for (const [side, change] of [
    ["file", { document_id: undefined }],
    ["file", { document_version: "" }],
    ["split", { document_id: "document:../path" }],
    ["split", { document_version: "unverified" }],
    ["split", { document_writable: "false" }]
  ]) {
    const fixture = reader(navigation)
    Object.assign(fixture[side], change)
    await assert.rejects(frameData(values, navigation, fixture.open), /verified document/)
    assert.deepEqual(fixture.reads, side === "file" ? [source] : [source, guide])
  }
}
