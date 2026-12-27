import assert from "node:assert/strict"
import childProcess from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { format, parseArgs } from "node:util"

import { frameData, frameOptions, frameWorktree, renderFrame } from "./frame.mjs"
import { launchPacket } from "./typography.mjs"

const options = { ...frameOptions, "no-build": { type: "boolean" } }
const flags = (...args) => parseArgs({ args, options }).values
const chat = { id: "37fb2971-1c49-472a-806b-38c0514d0f4a" }
const file = { id: "file:D582001D-B151-40AE-9977-EFD38D59999D", kind: "file", format: "md" }
const navigation = { workspaces: [{ home: chat, tabs: [file] }] }
const find = (tab, ...extra) => flags("--worktree", "--find-stdin", "--tab", tab, ...extra)
const chatPage = { ok: true, route: chat.id, lines: [{ text: "One answer", user: false }] }
const unread = {
  get isTTY() {
    return assert.fail("Unexpected stdin access")
  }
}

test("Find preserves split UTF-8 and whitespace only in the requested chat frame", async () => {
  const query = '\uFEFF  "🌱" cafe\u0301 \\  '
  const bytes = Buffer.from(query)
  const input = [bytes.subarray(0, 1), bytes.subarray(1, 8), bytes.subarray(8)]
  const values = find(chat.id)
  const reads = []
  const open = (...args) => {
    reads.push(args)
    return chatPage
  }
  const data = await frameData(values, navigation, open, input)

  assert.deepEqual(reads, [[chat.id]])
  assert.deepEqual(JSON.parse(launchPacket(data, "")), {
    navigation,
    width: 1280,
    height: 820,
    scale: 1,
    dark: false,
    sidebar: true,
    page: chatPage,
    find: query,
    metal: ""
  })
  assert.deepEqual(values, find(chat.id))

  const plain = flags("--worktree", "--tab", chat.id)
  const next = await frameData(plain, navigation, () => chatPage, unread)
  assert.equal(Object.hasOwn(next, "find"), false)
})

test("Find accepts one byte through 512 bytes and stops on the first excess chunk", async () => {
  const full = "🌱".repeat(128)
  for (const query of ["x", full]) {
    const data = await frameData(find(chat.id), navigation, () => chatPage, [Buffer.from(query)])
    assert.equal(data.find, query)
  }

  function* oversized() {
    yield Buffer.from(full)
    yield Buffer.from("x")
    assert.fail("Read beyond the limit")
  }
  await rejectInput(oversized(), /1 to 512 bytes/)
  await rejectInput([], /1 to 512 bytes/)
})

async function rejectInput(input, reason) {
  await assert.rejects(frameData(find(chat.id), navigation, assert.fail, input), (error) => {
    assert.match(error.message, reason)
    assert.doesNotMatch(error.message, /private/)
    assert.equal(error.cause, undefined)
    return true
  })
}

test("invalid or failed stdin never opens a tab or discloses the query", async () => {
  await rejectInput({ isTTY: true }, /redirect/)
  await rejectInput([Buffer.from(" \u00a0\u2003 ")], /nonblank/)
  for (const code of [0, 1, 9, 10, 13, 31, 127, 128, 133, 159, 0x2028, 0x2029]) {
    await rejectInput([Buffer.from("private" + String.fromCodePoint(code))], /single line/)
  }
  for (const tail of [[0x80], [0xc0, 0xaf], [0xed, 0xa0, 0x80], [0xf0, 0x9f]]) {
    await rejectInput([Buffer.from("private"), Buffer.from(tail)], /valid UTF-8/)
  }

  await rejectInput(failedInput(), /read --find-stdin/)
})

async function* failedInput() {
  yield Buffer.from("private")
  throw new Error("private")
}

test("Find requires one worktree, one query flag and a chat or file UUID before setup", () => {
  assert.throws(() => frameWorktree(flags("--find-stdin", "--tab", chat.id)), /--worktree/)
  assert.throws(() => frameWorktree(flags("--worktree", "--find-stdin")), /one --tab/)
  assert.throws(() => frameWorktree(find(chat.id, "--worktree")), /--worktree once/)
  assert.throws(() => frameWorktree(find(chat.id, "--find-stdin")), /--find-stdin once/)
  for (const tab of ["", "session", "file:", "file:pane", "archive:" + chat.id, "bot:" + chat.id])
    assert.throws(() => frameWorktree(find(tab)), /--tab.*UUID/)
})

function frameCommand(t) {
  const original = process.argv
  t.after(() => {
    process.argv = original
  })
  return (...args) => {
    process.argv = [...original.slice(0, 2), "frame", ...args]
    return flags(...args)
  }
}

test("Find rejects repeated single-value options across both command line syntaxes", (t) => {
  const command = frameCommand(t)
  const repeated = [["--tab=" + file.id], ["--dark", "--dark"], ["--scale=1", "--scale", "2"]]
  for (const extra of repeated) {
    const values = command("--worktree", "--find-stdin", "--tab", chat.id, ...extra)
    assert.throws(() => frameWorktree(values), /one --(tab|dark|scale)/)
  }
})

test("Find rejects other frame actions before reading stdin or opening routes", async () => {
  for (const conflict of [
    "--draft-stdin",
    "--attachment=missing.png",
    "--lightbox",
    "--opening",
    "--worked=" + chat.id,
    "--tools",
    "--above-bottom=0",
    "--preview",
    "--follow=guide.md",
    "--bots",
    "--thread=" + chat.id,
    "--archive",
    "--sidebar-drawer",
    "--inspector",
    "--info",
    "--palette",
    "--updates",
    "--rename",
    "--harnesses",
    "--models",
    "--parameters",
    "--locations",
    "--projects",
    "--project=" + chat.id,
    "--harness=studio",
    "--model=small",
    "--effort=high"
  ]) {
    const values = find(chat.id, conflict)
    const reason = new RegExp("--find-stdin .*" + conflict.split("=")[0])
    await assert.rejects(frameData(values, navigation, assert.fail, unread), reason)
  }
})

test("Find checks the selected tab's identity and kind before consuming stdin", async () => {
  for (const row of [
    { tabs: [] },
    { home: chat, tabs: [chat] },
    { home: chat, tabs: [], archived: true },
    { tabs: [{ ...chat, kind: "terminal" }] },
    { tabs: [{ ...chat, kind: "browser" }] },
    { tabs: [{ ...chat, kind: "file" }] }
  ]) {
    const view = { workspaces: [row] }
    await assert.rejects(frameData(find(chat.id), view, assert.fail, unread), /active|unavailable/)
  }
  const view = { workspaces: [{ tabs: [{ id: file.id, kind: "chat" }] }] }
  await assert.rejects(frameData(find(file.id), view, assert.fail, unread), /active chat or file/)
})

test("file variants reuse one unmatched query only over private renderer stdin", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "blood-find-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const command = frameCommand(t)
  const values = command(
    "--worktree",
    "--find-stdin",
    "--tab",
    file.id,
    "--output",
    join(directory, "file.png"),
    "--size=640x520",
    "--scale=2",
    "--dark",
    "--hide-sidebar",
    "--timings",
    "--no-build",
    "--variant=420x320",
    "--variant=960x640@1x:light"
  )
  const query = "private unmatched query"
  const { read, messages, spawn } = mockRenderer(t, query)

  const plan = frameWorktree(values)
  assert.equal(plan.reportUpdates, false)
  const page = { route: file.id, ok: true, document: "" }
  const open = t.mock.fn(() => page)
  const binary = join(directory, "blood")
  await renderFrame(binary, directory, values, navigation, { open, verify: () => {} })

  assert.equal(read.mock.callCount(), 1)
  assert.deepEqual(
    open.mock.calls.map((call) => call.arguments),
    [[file.id]]
  )
  assert.equal(spawn.mock.callCount(), 3)
  for (const call of spawn.mock.calls) {
    const [program, argv, { input, ...settings }] = call.arguments
    assert.equal(argv[0], "--frame")
    assert.deepEqual(settings.stdio, ["pipe", "ignore", "ignore"])
    assert.doesNotMatch(JSON.stringify([program, argv, settings]), /private unmatched query/)
    const { find: text, ...frame } = JSON.parse(input)
    assert.equal(text, query)
    assert.deepEqual(frame.page, page)
    assert.equal(frame.sidebar, false)
    assert.doesNotMatch(JSON.stringify(frame), /private unmatched query/)
  }
  assert.match(messages.join("\n"), /frame publish/)
  assert.doesNotMatch(JSON.stringify([messages, plan, values]), /private unmatched query/)
})

function mockRenderer(t, query) {
  const read = t.mock.fn(() => [Buffer.from(query)][Symbol.iterator]())
  t.mock.getter(process, "stdin", () => ({ [Symbol.iterator]: read }))
  const messages = []
  t.mock.method(console, "error", (...args) => messages.push(format(...args)))
  t.mock.method(console, "log", (...args) => messages.push(format(...args)))

  const spawn = t.mock.method(childProcess, "spawnSync", renderHeader)
  t.after(() => {
    spawn.mock.restore()
    syncBuiltinESMExports()
  })
  syncBuiltinESMExports()
  return { read, messages, spawn }
}

function renderHeader(_program, [, path], { input }) {
  const { width, height, scale } = JSON.parse(input)
  const header = Buffer.alloc(24)
  header.writeUInt32BE(width * scale, 16)
  header.writeUInt32BE(height * scale, 20)
  writeFileSync(path, header, { flag: "wx" })
  return { status: 0 }
}

test("Go to Line opens one local file without consuming or saving input", async () => {
  const requested = (...extra) => flags("--worktree", "--go-to-line", "--tab", file.id, ...extra)
  const page = { ok: true, route: file.id, document: "first\nsecond" }
  const reads = []
  const data = await frameData(
    requested("--dark"),
    navigation,
    (id) => {
      reads.push(id)
      return page
    },
    unread
  )
  assert.deepEqual(reads, [file.id])
  assert.equal(data.go_to_line, true)
  assert.deepEqual(data.page, page)
  const wrong = flags("--worktree", "--go-to-line", "--tab", chat.id)
  for (const values of [
    wrong,
    requested("--go-to-line"),
    requested("--find-stdin"),
    requested("--preview"),
    requested("--inspector"),
    requested("--rename")
  ]) {
    await assert.rejects(
      () => frameData(values, navigation, () => assert.fail("No file reads"), unread),
      /go-to-line/
    )
  }
})
