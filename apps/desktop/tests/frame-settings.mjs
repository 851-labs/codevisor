import assert from "node:assert/strict"
import childProcess from "node:child_process"
import fs, { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { frameInput, frameOptions, renderFrame } from "../dev-frame.mjs"

const rendererPlatforms = { skip: !["darwin", "linux"].includes(process.platform) }
const offline = {
  settings: true,
  port: 0,
  pid: 0,
  bootId: "",
  sidebar: false,
  inspector: false,
  tools: false,
  aboveBottom: 0
}

function select(...args) {
  return frameOptions(["--settings", ...args], assert.fail)
}

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "desktop-settings-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const output = join(directory, "settings.png")
  const args = ["--settings", "--output", output]
  const options = (...flags) => frameOptions([...args, ...flags], assert.fail)
  return { directory, output, args, options }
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

test("only known settings sections can be requested, before server discovery", (t) => {
  const { options, output } = fixture(t)
  for (const section of ["general", "shortcuts"]) {
    const spec = options("--section", section, "--variant", "780x560:dark").spec
    assert.equal(spec.section, section)
    assert.equal(spec.variants.length, 1)
  }
  assert.throws(() => options("--section", "unknown"), /--section/)
  assert.throws(() => options("--section", "general", "--section", "shortcuts"), /once/)
  assert.throws(
    () => frameOptions(["--worktree", "--section=general", "--output", output], assert.fail),
    /--section/
  )
})

test("settings defaults stay offline and leave the next worktree frame unchanged", (t) => {
  const { output, options } = fixture(t)
  const frame = options()
  assert.equal(frame.build, true)
  assert.deepEqual(JSON.parse(frameInput(frame, {}, -1)), {
    ...offline,
    output,
    dimensions: {},
    width: 900,
    height: 612,
    scale: 1,
    dark: false
  })

  const server = t.mock.fn(() => ({ origin: "http://127.0.0.1:48923", pid: 27, bootId: "live" }))
  const ordinary = frameOptions(["--worktree", "--output", output], server)
  assert.equal(server.mock.callCount(), 1)
  assert.equal(Object.hasOwn(ordinary.spec, "settings"), false)
  assert.partialDeepStrictEqual(ordinary.spec, {
    port: 48923,
    pid: 27,
    bootId: "live",
    sidebar: true,
    width: 1280,
    height: 820
  })
  assert.throws(() => frameOptions(["--output", output], server), /--worktree/)
})

test("the CLI rejects --worktree before server discovery", rendererPlatforms, async (t) => {
  const original = process.argv
  t.after(() => {
    process.argv = original
  })
  process.argv = [...original.slice(0, 2), "frame", "--worktree", "--settings", "--output=view.png"]
  const probes = mockBuiltin(t, fs, "existsSync", () => false)
  mockBuiltin(t, childProcess, "spawnSync", assert.fail)

  await assert.rejects(import("../dev.mjs"), /--settings .*--worktree/)
  assert.equal(probes.mock.callCount(), 0)
})

test("the staged renderer gets dimensions and settings variants", rendererPlatforms, (t) => {
  const { directory, output, args } = fixture(t)
  const binary = join(directory, "desktop")
  const dimensions = { launchWidth: 720 }
  writeFileSync(binary + "-frame", "")
  writeFileSync(join(directory, "dimensions.json"), JSON.stringify(dimensions))
  const spawn = mockBuiltin(t, childProcess, "spawnSync", () => ({ status: 0 }))
  const log = t.mock.method(console, "log", () => {})
  const flags = [
    ...args,
    "--no-build",
    "--size",
    "960x640",
    "--dark",
    "--variant",
    "780x560:dark",
    "--variant=900x612@1x:light",
    "--scale",
    "2",
    "--timings"
  ]
  renderFrame(flags, assert.fail, directory, binary, assert.fail)

  assert.equal(spawn.mock.callCount(), 1)
  const [program, argv, { env, input }] = spawn.mock.calls[0].arguments
  assert.equal(program, binary + "-frame")
  assert.deepEqual(argv, ["--render-frame"])
  assert.deepEqual(
    Object.keys(env).filter((key) => key.startsWith("CODEVISOR_")),
    []
  )
  const small = join(directory, "settings-780x560-2x-dark.png")
  const light = join(directory, "settings-900x612-1x-light.png")
  assert.deepEqual(JSON.parse(input), {
    ...offline,
    dimensions,
    output,
    width: 960,
    height: 640,
    dark: true,
    scale: 2,
    timings: true,
    variants: [
      { width: 780, height: 560, scale: 2, dark: true, output: small },
      { width: 900, height: 612, scale: 1, dark: false, output: light }
    ]
  })
  assert.deepEqual(
    log.mock.calls.map((call) => call.arguments),
    [[output], [small], [light]]
  )
})

test("settings reject competing views, private inputs and repeated flags before discovery", (t) => {
  const { options } = fixture(t)
  for (const flag of [
    "--worktree",
    "--layout=missing.json",
    "--tab=private",
    "--attachment=missing.png",
    "--draft-stdin",
    "--find-stdin",
    "--palette",
    "--bots",
    "--parameters",
    "--hide-sidebar",
    "--sidebar-drawer",
    "--inspector",
    "--above-bottom=0",
    "--tools"
  ]) {
    const name = flag.split("=")[0]
    assert.throws(() => options(flag), new RegExp("--settings .*" + name))
  }
  assert.throws(() => options("--settings"), /--settings once/)
  assert.throws(() => options("--scale=1", "--scale", "2"), /--scale once/)
  assert.throws(() => options("--output=another.png"), /--output once/)
})

test("invalid settings argv never echo private values", (t) => {
  const { options } = fixture(t)
  for (const flags of [
    ["--find-stdin=private"],
    ["--draft-stdin", "private"],
    ["--profile=private"],
    ["--settings=private"],
    ["private"]
  ]) {
    assert.throws(
      () => options(...flags),
      (error) => {
        assert.match(error.message, /--settings|--draft-stdin|--find-stdin/)
        assert.doesNotMatch(error.message, /private/)
        assert.equal(error.cause, undefined)
        return true
      }
    )
  }
})

test("every settings size must fit the window in logical points", (t) => {
  const { options } = fixture(t)
  const { spec } = options("--size=780x560", "--variant=2560x1600")
  assert.equal(spec.width, 780)
  assert.equal(spec.height, 560)
  for (const flag of ["--size", "--variant"]) {
    for (const size of ["779x560", "780x559", "2561x1600", "2560x1601", "0900x612"]) {
      assert.throws(() => options("--scale=2", flag, size), new RegExp(flag))
    }
  }
  assert.throws(() => options("--scale=3"), /--scale/)
  assert.throws(() => options("--variant=900x612@1x:light"), /Duplicate --variant/)
})

test("settings require a fresh PNG for the base and every sibling", (t) => {
  const { directory, output, options } = fixture(t)
  assert.throws(() => select(), /--output/)
  assert.throws(() => select("--output", join(directory, "settings.jpg")), /--output/)
  assert.throws(() => select("--output", join(directory, "missing", "out.png")), /directory/)

  const sibling = join(directory, "settings-780x560-1x-dark.png")
  writeFileSync(sibling, "original")
  assert.throws(() => options("--variant=780x560:dark"), /already exists/)
  assert.equal(readFileSync(sibling, "utf8"), "original")
  writeFileSync(output, "base")
  assert.throws(() => options(), /--output/)
  assert.equal(readFileSync(output, "utf8"), "base")
})
