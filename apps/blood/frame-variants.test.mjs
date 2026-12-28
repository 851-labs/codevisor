import assert from "node:assert/strict"
import childProcess from "node:child_process"
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { createRequire, syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { format, parseArgs } from "node:util"

import { frameOptions, frameWorktree, renderFrame } from "./frame.mjs"

const sharp = createRequire(new URL("../server/package.json", import.meta.url))("sharp")
const options = { ...frameOptions, "no-build": { type: "boolean" } }
const draft = "  first line\n🌱 second line\n"
const tab = { id: "session", kind: "chat", folder: "tree:1" }
const navigation = { workspaces: [{ home: tab, tabs: [] }] }

function fixture(t, sizes = []) {
  const directory = mkdtempSync(join(tmpdir(), "blood-variants-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const output = join(directory, "chat.png")
  const binary = join(directory, "blood")
  const values = (...flags) => parseArgs({ args: ["--output", output, ...flags], options }).values
  const render = (flags, client, view = navigation) =>
    renderFrame(binary, directory, flags, view, client)

  const read = t.mock.fn(() => [Buffer.from(draft)][Symbol.iterator]())
  t.mock.getter(process, "stdin", () => ({ [Symbol.iterator]: read }))
  const requests = []
  const spawn = t.mock.method(childProcess, "spawnSync", (program, [mode, path], { input }) => {
    assert.equal(program, binary)
    const [width, height] = sizes[requests.length]
    requests.push({ mode, input, path })
    const header = Buffer.from("89504e470d0a1a0a0000000d494844520000000000000000", "hex")
    header.writeUInt32BE(width, 16)
    header.writeUInt32BE(height, 20)
    writeFileSync(path, header, { flag: "wx" })
    return { status: 0 }
  })
  t.after(() => {
    spawn.mock.restore()
    syncBuiltinESMExports()
  })
  syncBuiltinESMExports()
  return { directory, values, render, read, requests }
}

test("one chat, inspector and stdin draft feed every native frame in request order", async (t) => {
  const { directory, values, render, read, requests } = fixture(t, [
    [1280, 1040],
    [1280, 820],
    [840, 640]
  ])
  const flags = values(
    "--worktree",
    "--tab=session",
    "--inspector",
    "--above-bottom=125",
    "--hover=419,319",
    "--draft-stdin",
    "--size=640x520",
    "--scale=2",
    "--dark",
    "--variant",
    "1280x820@1x:light",
    "--variant=420x320",
    "--timings"
  )
  const view = { ...navigation, files: [Array(1024).fill(12)], dark_files: [Array(1024).fill(23)] }
  const page = { route: tab.id, ok: true, lines: [{ text: "Selected chat" }] }
  const folder = { route: tab.folder, ok: true, entries: [] }
  const routes = []
  const open = (route) => {
    routes.push(route)
    return route === tab.id ? page : folder
  }
  const timings = []
  t.mock.method(console, "error", (...args) => timings.push(format(...args)))
  const names = ["chat.png", "chat-1280x820-1x-light.png", "chat-420x320-2x-dark.png"]
  let verified = 0
  const verify = () => {
    assert.equal(requests.length, names.length)
    if (verified === 0 && process.platform !== "win32") {
      for (const { path } of requests) {
        assert.equal(statSync(dirname(path)).mode & 0o077, 0)
        assert.equal(statSync(path).mode & 0o777, 0o600)
      }
    }
    const published = readdirSync(directory).filter((name) => name.endsWith(".png"))
    assert.deepEqual(published.toSorted(), names.slice(0, verified).toSorted())
    verified++
  }

  await render(flags, { open, verify, metal: "local" }, view)

  assert.deepEqual(routes, [tab.id, tab.folder])
  assert.equal(read.mock.callCount(), 1)
  assert.equal(verified, 3)
  assert.deepEqual(readdirSync(directory).toSorted(), names.toSorted())
  const frames = requests.map(({ mode, input }) => {
    assert.equal(mode, "--frame")
    return JSON.parse(input)
  })
  const shared = {
    navigation: view,
    sidebar: true,
    draft,
    above_bottom: 125,
    hover: { x: 419, y: 319 },
    page,
    folder,
    metal: "local"
  }
  assert.deepEqual(frames, [
    { ...shared, width: 640, height: 520, scale: 2, dark: true },
    { ...shared, width: 1280, height: 820, scale: 1, dark: false },
    { ...shared, width: 420, height: 320, scale: 2, dark: true }
  ])
  assert.equal(timings.length, 7)
  assert.match(timings[0], /^frame 1\/3 prepare \d+ms$/)
  assert.match(timings[5], /^frame 3\/3 render \d+ms$/)
  assert.match(timings[6], /^frame publish \d+ms$/)
})

test("update discovery accounts for a docked sidebar in any requested view", (t) => {
  const { values } = fixture(t)
  const request = (...args) => frameWorktree(values("--worktree", "--size=640x520", ...args))
  assert.equal(request("--variant=719x400").reportUpdates, false)
  assert.equal(request("--variant=719x400", "--variant=720x400").reportUpdates, true)
  assert.equal(request("--variant=720x400", "--hide-sidebar").reportUpdates, false)
  assert.equal(request("--variant=719x400", "--sidebar-drawer").reportUpdates, true)
})

test("hover must fit even the last variant before reading or rendering any frame", async (t) => {
  const { values, render, read, requests } = fixture(t)
  const client = { open: assert.fail, verify: assert.fail }
  for (const point of ["420,0", "0,320"]) {
    const flags = values(
      "--worktree",
      "--tab=session",
      "--draft-stdin",
      "--hover=" + point,
      "--variant=900x600",
      "--variant=420x320@2x:dark"
    )
    assert.throws(() => frameWorktree(flags), /--hover.*420x320/)
    await assert.rejects(render(flags, client), /--hover.*420x320/)
  }
  assert.equal(read.mock.callCount(), 0)
  assert.deepEqual(requests, [])
})

test("variants keep the Bots palette and its restrictions", async (t) => {
  const { values, render, requests, read } = fixture(t, [
    [1280, 820],
    [420, 320]
  ])
  const query = "  " + "🌿".repeat(63) + "  "
  const flags = values(
    "--worktree",
    "--no-build",
    "--bots",
    "--palette",
    "--palette-query=" + query,
    "--variant=420x320"
  )
  const view = { ...navigation, bot_access: true }
  const list = { route: "@bots", ok: true, bots: [] }
  const open = t.mock.fn(() => list)
  const client = { open, verify: () => {} }
  await assert.rejects(
    render({ ...flags, "draft-stdin": true }, client, view),
    /--palette.*--draft/
  )
  assert.equal(read.mock.callCount(), 0)
  await render(flags, client, view)
  assert.equal(open.mock.callCount(), 1)
  assert.equal(requests.length, 2)
  for (const { input } of requests) {
    const frame = JSON.parse(input)
    assert.equal(frame.palette, true)
    assert.equal(frame.palette_query, query)
    assert.deepEqual(frame.bots, list)
    assert.deepEqual(frame.navigation.workspaces, navigation.workspaces)
  }
})

test("preflight rejects unsafe requests before tab, draft or renderer access", async (t) => {
  const { directory, values, render, read, requests } = fixture(t)
  const client = { open: assert.fail, verify: assert.fail }
  const flags = values("--worktree", "--tab=session", "--draft-stdin", "--variant=420x320")
  assert.throws(() => frameWorktree({ ...flags, worktree: undefined }), /--worktree/)
  assert.throws(
    () =>
      frameWorktree(
        values("--worktree", "--size=640x520", "--sidebar-drawer", "--variant=720x400")
      ),
    /--sidebar-drawer/
  )
  await assert.rejects(render(flags, { open: assert.fail }), /verified/)
  await assert.rejects(render({ ...flags, variant: ["1280x820"] }, client), /Duplicate/)

  const sibling = "chat-420x320-1x-light.png"
  writeFileSync(join(directory, sibling), "already here")
  await assert.rejects(render(flags, client), /already exists/)
  assert.equal(read.mock.callCount(), 0)
  assert.deepEqual(requests, [])
  assert.deepEqual(readdirSync(directory), [sibling])
  assert.equal(readFileSync(join(directory, sibling), "utf8"), "already here")
})

function pictureRequest({ mode, input }) {
  assert.equal(mode, "--frame-picture")
  let offset = 0
  function layer() {
    const width = input.readUInt16BE(offset)
    const height = input.readUInt16BE(offset + 2)
    const start = offset + 4
    offset = start + width * height * 4
    return { width, height, pixels: input.subarray(start, offset) }
  }
  const original = layer()
  const layers = Array.from({ length: input[offset++] }, layer)
  const frame = JSON.parse(input.toString("utf8", offset))
  return { original, layers, frame }
}

test("lightboxes retain the staged picture and fit its layers to each viewport", async (t) => {
  const { directory, values, render, requests } = fixture(t, [
    [1280, 820],
    [840, 640]
  ])
  const path = join(directory, "flower.png")
  const create = { width: 1024, height: 128, channels: 4, background: "#ff3000" }
  await sharp({ create }).png().toFile(path)
  const flags = values(
    "--worktree",
    "--attachment",
    path,
    "--lightbox",
    "--variant=420x320@2x:dark"
  )
  await render(flags, { open: assert.fail, verify: () => {} })

  const [base, small] = requests.map(pictureRequest)
  assert.equal(base.original.width, 1024)
  assert.equal(base.original.height, 128)
  assert.deepEqual(small.original, base.original)
  assert.equal(base.layers[0].width, 512)
  assert.equal(small.layers[0].width, 584)
  assert.equal(small.layers[0].height, 73)
  assert.equal(base.frame.lightbox, base.frame.assets[0].id)
  assert.deepEqual(small.frame.assets, base.frame.assets)
  assert.equal(small.frame.lightbox, base.frame.lightbox)
  assert.equal(small.frame.dark, true)
  assert.equal(small.frame.image, undefined)
  assert.equal(JSON.stringify(small.frame).includes(directory), false)
  assert.deepEqual(readdirSync(directory).toSorted(), [
    "chat-420x320-2x-dark.png",
    "chat.png",
    "flower.png"
  ])
})

test("a changed boot stops publication after the last verified image and cleans up", async (t) => {
  const { directory, values, render, requests } = fixture(t, [
    [1280, 820],
    [420, 320],
    [640, 480],
    [960, 638]
  ])
  const flags = values("--worktree", "--variant=420x320", "--variant=640x480", "--variant=960x638")
  const changed = new Error("Worktree server changed")
  let checks = 0
  const verify = async () => {
    if (++checks === 3) throw changed
  }
  await assert.rejects(render(flags, { open: assert.fail, verify }), {
    message: /2 images already saved.*Worktree server changed/,
    cause: changed
  })
  assert.equal(requests.length, 4)
  assert.equal(checks, 3)
  assert.deepEqual(readdirSync(directory).toSorted(), ["chat-420x320-1x-light.png", "chat.png"])
})

test("a competing writer keeps its sibling PNG even after variant preflight", async (t) => {
  const { directory, values, render } = fixture(t, [
    [1280, 820],
    [420, 320]
  ])
  const flags = values("--worktree", "--variant=420x320")
  const sibling = join(directory, "chat-420x320-1x-light.png")
  let checks = 0
  const verify = () => {
    if (++checks === 2) writeFileSync(sibling, "other frame", { flag: "wx" })
  }
  await assert.rejects(
    render(flags, { open: assert.fail, verify }),
    /1 image already saved.*EEXIST/
  )
  assert.equal(readFileSync(sibling, "utf8"), "other frame")
  assert.deepEqual(readdirSync(directory).toSorted(), ["chat-420x320-1x-light.png", "chat.png"])
})

test("a wrong scale on the second render leaves no published or staged images", async (t) => {
  const { directory, values, render } = fixture(t, [
    [1280, 820],
    [420, 320]
  ])
  const verify = t.mock.fn()
  const flags = values("--worktree", "--variant=420x320@2x")
  await assert.rejects(
    render(flags, { open: assert.fail, verify }),
    /render variant 1.*wrong scale/
  )
  assert.equal(verify.mock.callCount(), 0)
  assert.deepEqual(readdirSync(directory), [])
})

test("a single offline frame still needs no worktree or verifier", async (t) => {
  const { directory, values, render, requests } = fixture(t, [[1280, 820]])
  await render(values(), { open: assert.fail })
  assert.equal(requests.length, 1)
  assert.deepEqual(readdirSync(directory), ["chat.png"])
})
