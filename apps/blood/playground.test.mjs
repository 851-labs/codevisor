import assert from "node:assert/strict"
import childProcess from "node:child_process"
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { isAbsolute, join, relative } from "node:path"
import { test } from "node:test"

import { parseBuildArgs } from "./dev-build.mjs"
import { playgroundOptions, playgroundPlan, runPlayground } from "./playground.mjs"

function parse(...args) {
  const { values, build } = parseBuildArgs("playground", args, playgroundOptions)
  return { plan: playgroundPlan(values, args), build, reuse: values["no-build"] }
}

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "blood-playground-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const output = join(directory, "a new.png")
  const binary = join(directory, "blood")
  const run = (plan, metal = "") => runPlayground(binary, directory, plan, metal)
  return { directory, output, binary, run }
}

function png(width, height) {
  const header = Buffer.from("89504e470d0a1a0a0000000d494844520000000000000000", "hex")
  header.writeUInt32BE(width, 16)
  header.writeUInt32BE(height, 20)
  return header
}

test("interactive launch sends only display settings and a single line of typography", async (t) => {
  const { binary, directory, run } = fixture(t)
  const { plan, build, reuse } = parse("--dev", "--no-build")
  assert.equal(build.directory, "build-dev")
  assert.equal(reuse, true)
  const metal = 'shader\n{"dark":true}'
  const spawn = t.mock.method(childProcess, "spawnSync", (program, args, options) => {
    assert.equal(program, binary)
    assert.deepEqual(args, ["--playground"])
    assert.equal(options.cwd, directory)
    assert.equal(options.timeout, undefined)
    assert.deepEqual(new Set(Object.keys(options.env)), new Set(["HOME", "LANG", "PATH", "TMPDIR"]))
    const [line, ...rest] = options.input.split("\n")
    assert.deepEqual(rest, [""])
    assert.deepEqual(JSON.parse(line), {
      section: "marks",
      width: 1120,
      height: 760,
      scale: 1,
      metal
    })
    return { status: 0 }
  })
  await run(plan, metal)
  assert.equal(spawn.mock.callCount(), 1)
  assert.deepEqual(readdirSync(directory), [])
})

test("interactive appearance and window limits are independent of the section", () => {
  const { plan } = parse("--light", "--size=480x400", "--section", "controls")
  assert.deepEqual(plan.display, {
    section: "controls",
    width: 480,
    height: 400,
    scale: 1,
    dark: false
  })
  assert.equal(parse("--dark", "--size", "2560x1600").plan.display.dark, true)
})

test("invalid or ambiguous arguments cannot reach a build", (t) => {
  const { output } = fixture(t)
  for (const size of [
    "479x400",
    "480x399",
    "2561x400",
    "480x1601",
    "5e2x400",
    "0480x400",
    "480x400x2"
  ])
    assert.throws(() => parse("--size", size), /--size/)
  for (const scale of ["0", "3", "1.0", ""])
    assert.throws(() => parse("--output", output, "--scale", scale), /--scale/)
  assert.throws(() => parse("--scale=1"), /--output/)
  assert.throws(() => parse("--dark", "--light"), /--light/)
  assert.throws(() => parse("--section=marks\n--worktree"), /--section/)
  assert.throws(() => parse("--section=type", "--section", "motion"), /once/)
  assert.throws(() => parse("--output", output, "--output=" + output), /once/)
  assert.throws(() => parse("--dev", "--dev"), /once/)
  for (const flag of ["--worktree", "--live", "--tab=x", "--variant=x", "--settings", "--model=x"])
    assert.throws(() => parse(flag), { code: "ERR_PARSE_ARGS_UNKNOWN_OPTION" })
})

test("offscreen launches use private absolute paths and publish only scaled PNGs", async (t) => {
  const { directory, output, run } = fixture(t)
  const image = png(1200, 900)
  const relativePath = relative(process.cwd(), output)
  const { plan } = parse(
    "--section=materials",
    "--size=600x450",
    "--scale=2",
    "--output",
    relativePath
  )
  t.mock.method(childProcess, "spawnSync", (_, args, { input }) => {
    assert.equal(args.length, 2)
    assert.equal(args[0], "--playground")
    assert.equal(isAbsolute(args[1]), true)
    assert.deepEqual(JSON.parse(input), {
      section: "materials",
      width: 600,
      height: 450,
      scale: 2,
      dark: false,
      metal: ""
    })
    writeFileSync(args[1], image, { flag: "wx" })
    assert.equal(existsSync(output), false)
    return { status: 0 }
  })
  await run(plan)
  assert.deepEqual(readdirSync(directory), ["a new.png"])
  assert.deepEqual(readFileSync(output), image)
  if (process.platform !== "win32") assert.equal(statSync(output).mode & 0o777, 0o600)
})

test("preflight rejects invalid destinations and occupied names including dangling links", (t) => {
  const { directory, output } = fixture(t)
  for (const path of [output + ".jpg", join(directory, "missing", "a.png"), output + "\nb.png"])
    assert.throws(() => parse("--output", path), /--output/)
  writeFileSync(output, "existing")
  assert.throws(() => parse("--output", output), /--output/)
  if (process.platform === "win32") return
  const dangling = join(directory, "dangling.png")
  symlinkSync(join(directory, "missing"), dangling)
  assert.throws(() => parse("--output", dangling), /--output/)
  const alias = join(directory, "alias")
  symlinkSync(directory, alias)
  assert.throws(() => parse("--output", join(alias, "new.png")), /directory/)
})

test("a destination created during rendering wins and staging is cleaned up", async (t) => {
  const { directory, output, run } = fixture(t)
  const { plan } = parse("--output", output, "--dark", "--section=composer")
  t.mock.method(childProcess, "spawnSync", (_, [, path], { input }) => {
    assert.equal(JSON.parse(input).dark, true)
    writeFileSync(path, png(1120, 760))
    writeFileSync(output, "first", { flag: "wx" })
    return { status: 0 }
  })
  await assert.rejects(run(plan), /--output/)
  assert.equal(readFileSync(output, "utf8"), "first")
  assert.deepEqual(readdirSync(directory), ["a new.png"])
})

test("a directory replacement between validation and launch aborts rendering", async (t) => {
  const { directory, run } = fixture(t)
  const parent = join(directory, "images")
  mkdirSync(parent)
  const { plan } = parse("--output", join(parent, "shot.png"))
  renameSync(parent, join(directory, "original"))
  mkdirSync(parent)
  const spawn = t.mock.method(childProcess, "spawnSync", assert.fail)
  await assert.rejects(run(plan), /directory changed/)
  assert.equal(spawn.mock.callCount(), 0)
})

test("native failures, bad headers and wrong dimensions leave no output", async (t) => {
  const { directory, output, run } = fixture(t)
  const { plan } = parse("--output", output, "--section=motion")
  for (const [status, data, error] of [
    [1, png(1120, 760), /failed/],
    [0, "partial", /PNG/],
    [0, png(1120, 759), /dimensions/]
  ]) {
    const spawn = t.mock.method(childProcess, "spawnSync", (_, [, path]) => {
      writeFileSync(path, data)
      return { status }
    })
    await assert.rejects(run(plan), error)
    spawn.mock.restore()
    assert.deepEqual(readdirSync(directory), [])
  }
})

test("a staged hard link cannot expose or change permissions on another file", async (t) => {
  const { directory, output, run } = fixture(t)
  const source = join(directory, "source.png")
  writeFileSync(source, png(1120, 760))
  const before = statSync(source).mode
  t.mock.method(childProcess, "spawnSync", (_, [, path]) => {
    linkSync(source, path)
    return { status: 0 }
  })
  await assert.rejects(run(parse("--output", output).plan), /private/)
  assert.equal(statSync(source).mode, before)
  assert.deepEqual(readdirSync(directory), ["source.png"])
})
