import assert from "node:assert/strict"
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { frameInput, frameOptions } from "../dev-frame.mjs"

const local = { origin: "http://127.0.0.1:48923", pid: 27, bootId: "this-run" }
const tab = "aa7a394c-fe11-49c9-85c2-02d426d269fe"
const thread = "7267a7f6-83cf-485b-b134-e5c41b88da77"

function frameArgs(t) {
  const directory = mkdtempSync(join(tmpdir(), "bots-frame-"))
  t.after(() => rmSync(directory, { force: true, recursive: true }))
  return ["--worktree", "--bots", "--output", join(directory, "bots.png")]
}

test("Bots uses the checkout identity and supports docked, hidden and drawer sidebars", (t) => {
  const args = frameArgs(t)
  const request = (...flags) => {
    const options = frameOptions([...args, ...flags], local)
    return JSON.parse(frameInput(options, {}, -1))
  }

  const docked = request()
  assert.equal(docked.bots, true)
  assert.equal(docked.port, 48923)
  assert.equal(docked.pid, local.pid)
  assert.equal(docked.bootId, local.bootId)
  assert.equal(docked.sidebar, true)
  assert.equal(docked.sidebarDrawer, undefined)
  for (const key of ["thread", "tab", "file", "draft", "launch", "models"]) {
    assert.equal(Object.hasOwn(docked, key), false, key)
  }

  assert.equal(request("--hide-sidebar").sidebar, false)
  const drawer = ["--sidebar-drawer", "--size", "640x600"]
  const compact = request(...drawer, "--scale", "2", "--dark")
  assert.equal(compact.bots, true)
  assert.equal(compact.sidebarDrawer, true)
  assert.equal(compact.sidebar, true)
  assert.equal(compact.width, 640)
  assert.equal(compact.scale, 2)
  assert.equal(compact.dark, true)
  assert.throws(() => request(...drawer, "--info"), /--sidebar-drawer .*--info/)
  assert.throws(() => request(...drawer, "--hide-sidebar"), /--sidebar-drawer .*--hide-sidebar/)
  assert.throws(() => request("--sidebar-drawer"), /--sidebar-drawer .*720/)
})

test("Bots Info preserves the same home or thread and read-only checkout identity", (t) => {
  const args = [...frameArgs(t), "--hide-sidebar", "--dark", "--scale", "2"]
  const request = (...flags) => {
    const options = frameOptions([...args, ...flags], local)
    return JSON.parse(frameInput(options, {}, -1))
  }
  const bots = request()
  assert.deepEqual(request("--thread", thread), { ...bots, thread })
  assert.deepEqual(request("--info"), { ...bots, info: true })
  assert.deepEqual(request("--info", "--thread", thread), { ...bots, info: true, thread })
  const upper = thread.toUpperCase()
  assert.deepEqual(request(`--thread=${upper}`), { ...bots, thread: upper })
  assert.throws(() => request("--info", "--inspector"), /--bots .*--inspector/)
  assert.throws(() => request("--thread", thread, "--info", "--preview"), /--bots .*--preview/)
})

test("a thread requires one UUID, one worktree and one Bots selection", (t) => {
  const args = frameArgs(t)
  const target = ["--thread", thread]
  const options = (...flags) => frameOptions([...args, ...flags], local)
  assert.throws(() => frameOptions([...args.slice(1), ...target], local), /--worktree/)
  assert.throws(() => frameOptions([...args, ...target], undefined), /--worktree/)
  const code = args.filter((arg) => arg !== "--bots")
  assert.throws(() => frameOptions([...code, ...target], local), /--thread .*--bots/)
  assert.throws(() => options(...target, "--worktree"), /--worktree once/)
  assert.throws(() => options(...target, "--bots"), /--bots once/)
  assert.throws(() => options(...target, ...target), /--thread once/)
  assert.throws(() => options(...target, "--thread", tab), /--thread once/)
  assert.throws(() => options("--thread"), /--thread/)
  for (const id of ["", "unknown", "file:" + thread, thread.replaceAll("-", ""), thread + "/x"]) {
    assert.throws(() => options("--thread", id), /UUID for --thread/)
  }
})

test("Bots accepts piped text, one local image, or both in the same conversation", (t) => {
  const args = frameArgs(t)
  const image = args.at(-1) + ".JPEG"
  const input = args.at(-1) + ".stdin"
  const draft = "  🐚\tfirst\r\nsecond line  \n"
  writeFileSync(image, "selected")
  writeFileSync(input, draft)
  const options = (...flags) =>
    frameOptions([...args, "--sidebar-drawer", "--size", "640x600", ...flags], local)
  const bots = JSON.parse(frameInput(options(), {}, -1))
  const attach = ["--attachment", image]
  const attached = { ...bots, attachment: image }
  assert.deepEqual(JSON.parse(frameInput(options(...attach), {}, -1)), attached)

  for (const [flags, expected] of [
    [[], bots],
    [attach, attached]
  ]) {
    const frame = options("--draft-stdin", ...flags)
    assert.equal(Object.hasOwn(frame.spec, "draft"), false)
    const fd = openSync(input, "r")
    try {
      const request = JSON.parse(frameInput(frame, {}, fd))
      assert.deepEqual(request, { ...expected, draft })
    } finally {
      closeSync(fd)
    }
  }
})

test("Bot drafts require a single worktree and conflict with threads before file access", (t) => {
  const args = frameArgs(t)
  const options = (...flags) => frameOptions([...args, ...flags], local)
  const image = args.at(-1) + ".png"
  for (const [flag, ...values] of [["--draft-stdin"], ["--attachment", image]]) {
    const input = [flag, ...values]
    assert.throws(() => options(...input, "--thread", thread), new RegExp(`--thread .*${flag}`))
    assert.throws(() => options("--worktree", ...input), /--worktree once/)
    assert.throws(() => options(...input, ...input), new RegExp(`${flag} once`))
  }
  assert.throws(() => options("--attachment", image), /PNG or JPEG/)
})

test("Bots rejects Code controls with or without a thread", (t) => {
  const args = frameArgs(t)
  const options = (...flags) => frameOptions([...args, ...flags], local)
  assert.throws(() => options("--bots"), /--bots once/)
  assert.throws(() => options("--bots=false"), /--bots/)
  for (const [flag, ...values] of [
    ["--tab", tab],
    ["--tab", "file:" + tab],
    ["--tab", ""],
    ["--opening"],
    ["--lightbox"],
    ["--models"],
    ["--harness", "studio"],
    ["--model", "small"],
    ["--effort", "low"],
    ["--preview"],
    ["--worked", tab],
    ["--tools"],
    ["--above-bottom", "0"],
    ["--inspector"]
  ]) {
    const conflict = new RegExp(`--bots .*${flag}`)
    assert.throws(() => options(flag, ...values), conflict)
    assert.throws(() => options("--thread", thread, flag, ...values), conflict)
  }
})

test("Bots requires an explicit worktree with an exact loopback origin", (t) => {
  const args = frameArgs(t)
  assert.throws(() => frameOptions(args.slice(1), local), /--worktree/)
  assert.throws(() => frameOptions(args, undefined), /--worktree/)
  for (const origin of [
    [local.origin],
    "https://127.0.0.1:48923",
    "http://localhost:48923",
    "http://example.invalid:48923",
    "http://127.0.0.1:48923/other",
    "http://127.0.0.1:0",
    "http://127.0.0.1:80",
    "http://127.0.0.1:65536"
  ]) {
    assert.throws(() => frameOptions(args, { ...local, origin }), /worktree origin/)
  }
})
