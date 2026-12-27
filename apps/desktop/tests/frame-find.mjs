import assert from "node:assert/strict"
import childProcess from "node:child_process"
import fs, { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import tty from "node:tty"

import { frameInput, frameOptions, renderFrame } from "../dev-frame.mjs"

const local = { origin: "http://127.0.0.1:48923", pid: 27, bootId: "this-run" }
const session = "aa7a394c-fe11-49c9-85c2-02d426d269fe"
const pane = "7267A7F6-83CF-485B-B134-E5C41B88DA77"
const file = `file:${pane}`
const chunkSize = 3

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "find-frame-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const output = join(directory, "frame.png")
  const args = ["--worktree", "--output", output]
  const options = (...flags) => frameOptions([...args, "--find-stdin", ...flags], local)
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

function mockStdin(t) {
  let bytes = Buffer.alloc(0)
  const read = fs.readSync
  mockBuiltin(t, tty, "isatty", () => false)
  mockBuiltin(t, fs, "readSync", (fd, buffer, offset, length, position) => {
    if (fd !== 0) return read(fd, buffer, offset, length, position)
    const count = bytes.copy(buffer, offset, 0, Math.min(length, chunkSize))
    bytes = bytes.subarray(count)
    return count
  })
  return (input) => {
    bytes = Buffer.from(input)
  }
}

function chatRequest(t) {
  const frame = fixture(t).options("--tab", session)
  const supply = mockStdin(t)
  return (input) => {
    supply(input)
    return JSON.parse(frameInput(frame, {}, 0))
  }
}

function rejectsPrivately(run, reason) {
  assert.throws(run, (error) => {
    assert.match(error.message, reason)
    assert.doesNotMatch(error.message, /private/)
    return true
  })
}

test("Find preserves the exact chat query only in the renderer request", (t) => {
  const { args, options } = fixture(t)
  const plain = frameOptions([...args, "--tab", session], local)
  assert.equal(Object.hasOwn(JSON.parse(frameInput(plain, {}, -1)), "find"), false)

  const frame = options("--tab", session)
  const query = '\uFEFF  cafe\u0301 "🐚" \\  '
  const supply = mockStdin(t)
  supply(query)
  const request = JSON.parse(frameInput(frame, {}, 0))
  assert.equal(request.find, query)
  assert.equal(request.tab, session)
  assert.equal(request.file, undefined)
  assert.equal(request.draft, undefined)
  assert.equal(Object.hasOwn(frame.spec, "find"), false)
})

test(
  "file Find sends one query over stdin for all variants and prints only output paths",
  { skip: !["darwin", "linux"].includes(process.platform) },
  (t) => {
    const { directory, output, args } = fixture(t)
    const binary = join(directory, "desktop")
    writeFileSync(binary + "-frame", "")
    writeFileSync(join(directory, "dimensions.json"), "{}")
    const spawn = mockBuiltin(t, childProcess, "spawnSync", () => ({ status: 0 }))
    const log = t.mock.method(console, "log", () => {})
    const supply = mockStdin(t)
    const query = "private unmatched query"
    supply(query)

    const flags = [
      ...args,
      `--tab=${file}`,
      "--find-stdin",
      "--hide-sidebar",
      "--timings",
      "--size=960x640",
      "--scale=2",
      "--dark",
      "--variant=640x520",
      "--variant",
      "880x620@1x:light",
      "--no-build"
    ]
    renderFrame(flags, local, directory, binary, assert.fail)

    assert.equal(spawn.mock.callCount(), 1)
    const [program, argv, { input, ...options }] = spawn.mock.calls[0].arguments
    assert.equal(program, binary + "-frame")
    assert.deepEqual(argv, ["--render-frame"])
    assert.equal(options.stdio[0], "pipe")
    assert.equal(JSON.stringify(options).includes(query), false)
    const request = JSON.parse(input)
    assert.equal(request.tab, undefined)
    assert.equal(request.draft, undefined)
    assert.partialDeepStrictEqual(request, {
      file: pane,
      find: query,
      sidebar: false,
      timings: true,
      width: 960,
      height: 640,
      scale: 2,
      dark: true,
      variants: [
        { width: 640, height: 520, scale: 2, dark: true },
        { width: 880, height: 620, scale: 1, dark: false }
      ]
    })
    assert.deepEqual(
      log.mock.calls.map((call) => call.arguments),
      [
        [output],
        [join(directory, "frame-640x520-2x-dark.png")],
        [join(directory, "frame-880x620-1x-light.png")]
      ]
    )
  }
)

test("Find requires redirected input and rejects inline text without echoing it", (t) => {
  const { args, options } = fixture(t)
  for (const flags of [
    ["--find-stdin=private"],
    ["--find-stdin", "private"],
    ["--find", "private"],
    ["--find=private"]
  ]) {
    const parse = () => frameOptions([...args, "--tab", session, ...flags], local)
    rejectsPrivately(parse, /--find-stdin/)
  }

  const frame = options("--tab", session)
  mockBuiltin(t, tty, "isatty", () => true)
  mockBuiltin(t, fs, "readSync", assert.fail)
  assert.throws(() => frameInput(frame, {}, 0), /redirect .*--find-stdin/)
})

test("Find enforces the inclusive UTF-8 byte bounds and rejects malformed sequences", (t) => {
  const read = chatRequest(t)
  const full = "🐚".repeat(128)
  assert.equal(read("x").find, "x")
  assert.equal(read(full).find, full)
  assert.throws(() => read(""), /1 to 512 bytes/)
  assert.throws(() => read(full + "x"), /1 to 512 bytes/)
  for (const tail of [[0x80], [0xc0, 0x80], [0xed, 0xa0, 0x80], [0xf0, 0x9f]]) {
    const bytes = Buffer.concat([Buffer.from("private"), Buffer.from(tail)])
    rejectsPrivately(() => read(bytes), /--find-stdin .*UTF-8/)
  }
})

test("Find rejects blank text, control characters and line breaks without trimming them", (t) => {
  const read = chatRequest(t)
  assert.throws(() => read(" \u00a0\u2003 "), /nonblank/)
  for (const code of [0, 1, 9, 10, 13, 31, 127, 128, 133, 159, 0x2028, 0x2029]) {
    rejectsPrivately(() => read("private" + String.fromCodePoint(code)), /--find-stdin/)
  }
})

test("Find requires one worktree and exactly one active chat or file UUID", (t) => {
  const { args, options } = fixture(t)
  const find = [...args, "--tab", session, "--find-stdin"]
  assert.throws(() => frameOptions(find.slice(1), local), /--worktree/)
  assert.throws(() => frameOptions(find, undefined), /--worktree/)
  assert.throws(() => options(), /--find-stdin requires one --tab/)
  assert.throws(() => options("--tab", `archive:${pane}`), /archive:.*--find-stdin/)
  for (const tab of ["", "unknown", "file:", "file:unknown", `chat:${session}`, `bot:${pane}`]) {
    assert.throws(() => options("--tab", tab), /UUID for --tab/)
  }
  for (const tab of [session, file, `archive:${pane}`]) {
    assert.throws(() => options("--tab", tab, "--tab", session), /one --tab/)
  }
  for (const flag of ["--worktree", "--find-stdin"]) {
    assert.throws(() => options("--tab", session, flag), new RegExp(`${flag} once`))
  }
  assert.throws(() => options("--tab", file, "--dark", "--dark"), /--dark once/)
})

test("Find rejects other views and controls before loading their inputs", (t) => {
  const { options } = fixture(t)
  for (const [flag, ...values] of [
    ["--draft-stdin"],
    ["--attachment", "missing.png"],
    ["--opening"],
    ["--lightbox"],
    ["--worked", session],
    ["--tools"],
    ["--above-bottom", "0"],
    ["--palette"],
    ["--rename"],
    ["--models"],
    ["--parameters"],
    ["--projects"],
    ["--project", pane],
    ["--locations"],
    ["--harness", "studio"],
    ["--model", "small"],
    ["--effort", "high"],
    ["--preview"],
    ["--bots"],
    ["--thread", session],
    ["--sidebar-drawer", "--size=640x520"],
    ["--inspector"],
    ["--info"],
    ["--layout", "custom.json"]
  ]) {
    const tab = flag === "--preview" ? file : session
    const select = () => options("--tab", tab, flag, ...values)
    assert.throws(select, new RegExp(`--find-stdin .*${flag}`))
  }
  assert.throws(() => options("--tab", session, "--follow", "guide.md"), /--find-stdin/)
})

test("Go to Line opens only on a single plain file tab, without reading stdin", (t) => {
  const { args } = fixture(t)
  const line = (...flags) => frameOptions([...args, "--go-to-line", ...flags], local)
  const frame = line("--tab", file, "--scale", "2", "--dark")
  assert.equal(frame.spec.goToLine, true)
  assert.equal(frame.spec.file.toLowerCase(), pane.toLowerCase())
  assert.equal(frame.findStdin, undefined)
  for (const flags of [
    [],
    ["--tab", session],
    ["--tab", file, "--tab", file],
    ...["--go-to-line", "--find-stdin", "--rename", "--preview", "--inspector"].map((flag) => [
      "--tab",
      file,
      flag
    ])
  ]) {
    assert.throws(() => line(...flags))
  }
})
