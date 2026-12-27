import assert from "node:assert/strict"
import childProcess from "node:child_process"
import fs, { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { parseArgs } from "node:util"

import { parseFrameArgs } from "../desktop/dev-settings.mjs"
import { frameData, frameOptions, frameWorktree, renderFrame } from "./frame.mjs"

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "blood-settings-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const output = join(directory, "settings.png")
  const values = (...flags) => {
    const args = ["--settings", "--output", output, ...flags]
    return parseFrameArgs({ args, options: frameOptions }).values
  }
  return { directory, output, values }
}

function mockBuiltin(t, target, name, implementation) {
  const method = t.mock.method(target, name, implementation)
  t.after(() => {
    method.mock.restore()
    syncBuiltinESMExports()
  })
  syncBuiltinESMExports()
  return method
}

test("a settings conflict stops the CLI before worktree discovery or build setup", async (t) => {
  const original = process.argv
  t.after(() => {
    process.argv = original
  })
  process.argv = [...original.slice(0, 2), "frame", "--worktree", "--settings", "--output=view.png"]
  const probes = mockBuiltin(t, fs, "lstatSync", assert.fail)
  mockBuiltin(t, fs, "mkdirSync", assert.fail)

  await assert.rejects(import("./dev.mjs"), /--settings .*--worktree/)
  assert.equal(probes.mock.callCount(), 0)
})

test("only Settings can open offline shortcut frames", async (t) => {
  const { values } = fixture(t)
  for (const section of ["shortcuts", "general"]) {
    const inputs = values("--section", section, "--variant=780x560:dark")
    const packet = await frameData(inputs, {}, assert.fail)
    assert.equal(packet.section, section)
    assert.equal(packet.settings, true)
    assert.equal(packet.sidebar, false)
  }
  assert.throws(() => frameWorktree(values("--section=missing")), /--section/)
  assert.throws(() => values("--section=shortcuts", "--section=general"), /once/)
  assert.throws(
    () => parseFrameArgs({ args: ["--section=general"], options: frameOptions }),
    /--section/
  )
})

test("settings render each staged view with typography and no worktree data", async (t) => {
  const { directory, values } = fixture(t)
  const flags = values(
    "--no-build",
    "--dark",
    "--scale",
    "2",
    "--variant",
    "780x560:dark",
    "--variant=900x612@1x:light",
    "--timings"
  )
  const navigation = { checkout: "sample", workspaces: [{ name: "private" }], favorites: ["id"] }
  const client = { open: assert.fail, verify: assert.fail, metal: "local" }
  const binary = join(directory, "blood")
  const sizes = [
    [1800, 1224],
    [1560, 1120],
    [900, 612]
  ]
  const packets = []
  const timings = t.mock.method(console, "error", () => {})
  mockBuiltin(t, childProcess, "spawnSync", (program, argv, { env, input }) => {
    assert.equal(program, binary)
    assert.equal(argv.length, 2)
    assert.equal(argv[0], "--frame")
    assert.deepEqual(
      Object.keys(env).filter((key) => key.startsWith("CODEVISOR_")),
      []
    )
    const [width, height] = sizes[packets.length]
    packets.push(JSON.parse(input))
    const header = Buffer.alloc(24)
    header.writeUInt32BE(width, 16)
    header.writeUInt32BE(height, 20)
    writeFileSync(argv[1], header, { flag: "wx" })
    return { status: 0 }
  })
  const stdin = t.mock.getter(process, "stdin", () => ({ isTTY: true }))

  assert.equal(frameWorktree(flags).reportUpdates, false)
  await renderFrame(binary, directory, flags, navigation, client)
  assert.equal(stdin.mock.callCount(), 0)

  const shared = {
    navigation: { checkout: "sample", workspaces: [], files: [], pages: [] },
    settings: true,
    sidebar: false,
    metal: "local"
  }
  assert.deepEqual(packets, [
    { ...shared, width: 900, height: 612, scale: 2, dark: true },
    { ...shared, width: 780, height: 560, scale: 2, dark: true },
    { ...shared, width: 900, height: 612, scale: 1, dark: false }
  ])
  assert.match(timings.mock.calls.at(-1).arguments[0], /frame publish/)
  assert.deepEqual(readdirSync(directory).toSorted(), [
    "settings-780x560-2x-dark.png",
    "settings-900x612-1x-light.png",
    "settings.png"
  ])
})

test("settings leave normal offline and worktree behavior intact", async (t) => {
  const { output, values } = fixture(t)
  const navigation = { workspaces: [] }
  const settings = await frameData(values("--size=780x560"), navigation, assert.fail)
  assert.partialDeepStrictEqual(settings, { width: 780, height: 560, dark: false, scale: 1 })

  const ordinary = parseArgs({ args: ["--output", output], options: frameOptions }).values
  assert.deepEqual(await frameData(ordinary, navigation, assert.fail), {
    navigation,
    width: 1280,
    height: 820,
    scale: 1,
    dark: false,
    sidebar: true
  })
  assert.equal(frameWorktree({ ...ordinary, worktree: [true] }).reportUpdates, true)
  assert.throws(() => frameWorktree({ ...ordinary, variant: ["780x560"] }), /--worktree/)
})

test("settings reject worktree actions and stdin before preparing a frame", (t) => {
  const { output } = fixture(t)
  for (const conflict of [
    "--worktree",
    "--updates",
    "--archive",
    "--harnesses",
    "--tab=private",
    "--follow=private",
    "--attachment=missing.png",
    "--draft-stdin",
    "--find-stdin",
    "--info",
    "--hide-sidebar"
  ]) {
    const args = ["--settings", "--output", output, conflict]
    const flags = parseArgs({ args, options: frameOptions }).values
    const name = conflict.split("=")[0]
    assert.throws(() => frameWorktree(flags), new RegExp("--settings .*" + name))
  }
})

test("settings preflight rejects duplicate flags, invalid views and occupied PNGs", (t) => {
  const { directory, values } = fixture(t)
  const plan = (...args) => frameWorktree(values(...args))
  assert.throws(() => plan("--settings"), /--settings once/)
  assert.throws(() => plan("--dark", "--dark"), /--dark once/)
  assert.throws(() => plan("--size=900x612", "--size", "780x560"), /--size once/)
  assert.throws(() => plan("--layout=private.json"), /--settings .*--layout/)
  assert.throws(() => plan("--size=779x612"), /780x560/)
  assert.throws(() => plan("--variant=780x559@2x"), /780x560/)
  assert.throws(() => plan("--variant=900x612"), /Duplicate --variant/)

  const sibling = "settings-780x560-1x-light.png"
  writeFileSync(join(directory, sibling), "already here")
  assert.throws(() => plan("--variant=780x560"), /already exists/)
  assert.deepEqual(readdirSync(directory), [sibling])
})
