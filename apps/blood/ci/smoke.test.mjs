import assert from "node:assert/strict"
import { posix, win32 } from "node:path"
import { test } from "node:test"
import { crc32, deflateSync } from "node:zlib"

import { smokeBlood } from "./smoke.mjs"

const mac = {
  platform: "darwin",
  arch: "arm64",
  root: "/work/source tree",
  temp: "/scratch",
  binary: "/work/source tree/dist/blood/Codevisor Blood.app/Contents/MacOS/Codevisor Blood",
  tool: "/usr/bin/otool",
  imports: otool,
  path: posix
}
const windows = {
  platform: "win32",
  arch: "x64",
  root: "D:\\work\\source tree",
  temp: "D:\\runner temp",
  binary: "D:\\work\\source tree\\dist\\blood\\Codevisor Blood.exe",
  tool: "C:\\Visual Studio\\MSVC\\bin\\Hostx64\\x64\\dumpbin.exe",
  imports: dumpbin,
  path: win32
}
const icons = png(1120, 760, 3)
const workspace = png(1280, 820, 4)

test("macOS inspects and runs the staged bundle headlessly with an isolated home", () => {
  const run = fixture(mac)
  assert.equal(smokeBlood(run.options), mac.binary)
  const [inspection, ...launches] = run.calls
  assert.equal(inspection.file, mac.tool)
  assert.deepEqual(inspection.args, ["-L", mac.binary])
  checkLaunches(run, mac, launches)
  for (const { options } of launches) {
    assert.equal(options.env.HOME, run.cwd)
    assert.equal(options.env.TMPDIR, run.cwd)
    assert.equal(options.env.BLOOD_UI_FORCE_WARP, undefined)
  }
})

test("Mac local bundle inspects both nested binaries and enforces the correct signature gate", () => {
  for (const local of ["unsigned", "signed"]) {
    const run = fixture(mac)
    run.results.set("--interactive", { status: 2 })
    run.results.set("--sanity", { status: local === "signed" ? 0 : 3 })
    const { system } = run.options
    const spawn = system.spawnSync
    system.spawnSync = (file, args, opts) => {
      const result = spawn(file, args, opts)
      if (file !== mac.tool) return result
      return { ...result, stdout: result.stdout.replace(mac.binary, args[1]) }
    }
    assert.equal(smokeBlood({ ...run.options, local }), mac.binary)
    const tools = run.calls.filter(({ file }) => file === mac.tool)
    assert.deepEqual(
      tools.map(({ args }) => args[1]),
      [
        mac.binary,
        mac.binary.replace("MacOS/Codevisor Blood", "Helpers/CodevisorReader"),
        mac.binary.replace("MacOS/Codevisor Blood", "Frameworks/BloodImaging.node")
      ]
    )
    assert.deepEqual(run.calls.at(-1).args, ["--sanity"])
    assert.equal(run.calls.at(-1).options.env.HOME, run.cwd)
    for (const file of run.reads) run.stats.delete(file)
    run.results.set("--sanity", { status: local === "signed" ? 3 : 0 })
    assert.throws(() => smokeBlood({ ...run.options, local }), /sanity/)
  }
})

test("Windows uses x64 dumpbin and accepts system, release CRT and delayed imports", () => {
  const run = fixture(windows)
  run.inspection.stdout = dumpbin("DWRITE.dll")
  assert.equal(smokeBlood(run.options), windows.binary)
  const [inspection, ...launches] = run.calls
  assert.equal(inspection.file, windows.tool)
  assert.deepEqual(inspection.args, ["/dependents", "/nologo", windows.binary])
  checkLaunches(run, windows, launches)
  for (const { options } of launches) {
    assert.equal(options.env.BLOOD_UI_FORCE_WARP, "1")
    assert.equal(options.env.PATH, "C:\\Windows\\System32")
    assert.equal(options.env.USERPROFILE, run.cwd)
    assert.equal(options.env.TEMP, run.cwd)
    assert.equal(options.env.VCToolsInstallDir, undefined)
  }
  assert.equal(run.options.env.BLOOD_UI_FORCE_WARP, "0")
})

function checkLaunches(run, target, launches) {
  assert.deepEqual(
    launches.map(({ args }) => args),
    [
      ["--icons", "icons.png"],
      ["--frame", "workspace.png"],
      ["--reader"],
      ["--snapshot"],
      ["--playground"]
    ]
  )
  for (const { file } of launches) assert.equal(file, target.binary)
  for (const { args, options } of run.calls) {
    assert.equal(options.cwd, run.cwd)
    assert.equal(options.windowsHide, true)
    assert.equal(options.stdio[0], "ignore")
    assert.equal(options.input, undefined)
    assert.ok(!options.shell)
    assert.equal(options.env.BLOOD_BIN, undefined)
    assert.equal(options.env.DYLD_LIBRARY_PATH, undefined)
    assert.equal(options.env.NODE_OPTIONS, undefined)
    const limit = ["--reader", "--snapshot", "--playground"].includes(args[0]) ? 10_000 : 90_000
    assert.ok(options.timeout > 0 && options.timeout <= limit)
    assert.equal(options.killSignal, "SIGKILL")
  }
  assert.deepEqual(run.removed, [run.cwd])
}

test("unsupported runners, missing vcvars64 and linked or empty products never launch", () => {
  for (const [platform, arch] of [
    ["linux", "x64"],
    ["darwin", "x64"],
    ["win32", "arm64"]
  ]) {
    const run = fixture(mac)
    assert.throws(() => smokeBlood({ ...run.options, platform, arch }), /Unsupported/)
    assert.deepEqual(run.calls, [])
  }

  const run = fixture(windows)
  assert.throws(() => smokeBlood({ ...run.options, env: {} }), /vcvars64/)
  run.stats.set(windows.binary, regular(0))
  assert.throws(() => smokeBlood(run.options), /staged executable/)
  run.stats.set(win32.dirname(windows.binary), { isDirectory: () => false })
  assert.throws(() => smokeBlood(run.options), /staged directory/)
  assert.deepEqual(run.calls, [])
})

test("a temporary root resolving inside the checkout cannot supply the working directory", () => {
  const run = fixture(mac)
  run.options.system.realpathSync = (file) => (file === mac.temp ? mac.root + "/tmp" : file)
  assert.throws(() => smokeBlood(run.options), /outside the checkout/)
  assert.deepEqual(run.calls, [])
  assert.deepEqual(run.removed, [])
})

test("otool rejects non-system paths, path traversal and unparsed rows among valid imports", () => {
  for (const name of [
    "@rpath/Library.dylib",
    "@executable_path/helper",
    "@loader_path/helper",
    "/opt/homebrew/lib/libxml2.dylib",
    "/usr/local/lib/helper.dylib",
    "/usr/lib/../local/lib/helper.dylib",
    "/System/Library/Frameworks-extra/Other",
    "/Library/Frameworks/Other.framework/Other"
  ]) {
    rejectInspection(mac, otool() + library(name), /Unexpected macOS import/)
  }
  rejectInspection(mac, otool() + "\tunparsed\n", /Unexpected macOS import/)
  rejectInspection(mac, mac.binary + ":\n", /otool/)
  rejectInspection(mac, otool().replace(mac.binary, "/other"), /otool/)
})

test("dumpbin rejects debug runtimes, paths, unknown and malformed imports including delay loads", () => {
  for (const name of [
    "VCRUNTIME140D.dll",
    "vcruntime140_1d.dll",
    "MSVCP140D.dll",
    "ucrtbased.dll",
    "libgcc_s_seh-1.dll",
    "C:\\Windows\\System32\\kernel32.dll",
    "api-ms-win-fake.dll",
    "USER32.dll extra"
  ]) {
    rejectInspection(windows, dumpbin().replace("USER32.dll", name), /Unexpected Windows import/)
  }
  rejectInspection(windows, dumpbin("private.dll"), /private\.dll/)
  rejectInspection(windows, dumpbin().split("Summary")[0], /incomplete dumpbin/)
  rejectInspection(windows, dumpbin(""), /Empty dumpbin/)
})

test("missing, failed, empty or noisy import inspection stops before the first launch", () => {
  for (const target of [mac, windows]) {
    rejectInspection(target, "", /dependency list/)
    for (const result of [
      { status: 1 },
      { error: new Error("tool missing") },
      { stderr: "tool warning" }
    ]) {
      const run = fixture(target)
      Object.assign(run.inspection, result)
      assert.throws(() => smokeBlood(run.options), /returned 1|tool missing|tool warning/)
      assert.equal(run.calls.length, 1)
      assert.deepEqual(run.removed, [run.cwd])
    }
  }
})

function rejectInspection(target, stdout, reason) {
  const run = fixture(target)
  run.inspection.stdout = stdout
  assert.throws(() => smokeBlood(run.options), reason)
  assert.equal(run.calls.length, 1)
  assert.deepEqual(run.removed, [run.cwd])
}

test("a written image cannot override a failed render, signal or spawn failure", () => {
  for (const [flag, result, reason] of [
    ["--icons", { status: 4 }, /--icons returned 4/],
    ["--frame", { status: null, signal: "SIGABRT" }, /--frame returned SIGABRT/],
    ["--frame", { error: new Error("ENOENT") }, /ENOENT/]
  ]) {
    rejectLaunch(flag, result, reason)
  }
})

test("disallowed modes must explicitly exit 2 even when a timeout terminates the child", () => {
  rejectLaunch("--playground", { status: 0 }, /--playground returned 0, expected 2/)
  rejectLaunch("--reader", { status: 0 }, /--reader returned 0, expected 2/)
  rejectLaunch("--snapshot", { status: 1 }, /--snapshot returned 1, expected 2/)
  rejectLaunch("--snapshot", { status: 2, error: new Error("ETIMEDOUT") }, /ETIMEDOUT/)
})

function rejectLaunch(flag, result, reason) {
  const run = fixture(windows)
  run.results.set(flag, result)
  assert.throws(() => smokeBlood(run.options), reason)
  assert.equal(run.calls.at(-1).args[0], flag)
  assert.deepEqual(run.removed, [run.cwd])
}

test("missing, stale, linked and oversized captures fail without reading the file", () => {
  for (const stat of [
    undefined,
    { isFile: () => false },
    regular(10, 2),
    regular(64 * 1024 * 1024)
  ]) {
    const run = fixture(mac)
    run.images.delete("--icons")
    if (stat) run.captureStat = stat
    assert.throws(() => smokeBlood(run.options), /Missing|regular Blood capture/)
    assert.deepEqual(run.reads, [])
    assert.deepEqual(run.removed, [run.cwd])
  }
  const run = fixture(mac)
  run.stats.set(posix.join(run.cwd, "icons.png"), regular(icons.length))
  assert.throws(() => smokeBlood(run.options), /existing capture/)
  assert.equal(run.calls.length, 1)
  assert.deepEqual(run.reads, [])
})

test("each capture needs the matching dimensions, visible sidebar and body", () => {
  rejectImage("--frame", icons, /1280x820/)
  rejectImage("--icons", workspace, /1120x760/)
  rejectImage("--icons", png(1120, 760, 3, { sidebar: false }), /layout/)
  rejectImage("--frame", png(1280, 820, 4, { body: false }), /layout/)
  rejectImage("--frame", png(1280, 820, 4, { transparent: true }), /layout/)
})

test("PNG signatures and dimensions alone cannot pass corrupt or incomplete image data", () => {
  const corrupt = Buffer.from(icons)
  corrupt[corrupt.length - 13] ^= 1
  rejectImage("--icons", corrupt, /checksum/)
  rejectImage("--icons", icons.subarray(0, 33), /Incomplete PNG/)
  rejectImage("--icons", icons.subarray(1), /signature/)
  rejectImage("--icons", Buffer.concat([icons, icons]), /ending/)
  rejectImage("--icons", png(1120, 760, 3, { rows: 1 }), /data length/)
  rejectImage("--icons", png(1120, 760, 3, { filter: 5 }), /row filter/)
})

function rejectImage(flag, image, reason) {
  const run = fixture(mac)
  run.images.set(flag, image)
  assert.throws(() => smokeBlood(run.options), reason)
  assert.equal(run.calls.at(-1).args[0], flag)
  assert.deepEqual(run.removed, [run.cwd])
}

function fixture(target) {
  const { root, platform, arch, path, binary, temp, tool } = target
  const env = {
    VCToolsInstallDir: "C:\\Visual Studio\\MSVC\\",
    SystemRoot: "C:\\Windows",
    PATH: "development tools",
    BLOOD_BIN: "compiler",
    BLOOD_UI_FORCE_WARP: "0",
    DYLD_LIBRARY_PATH: "external libraries",
    NODE_OPTIONS: "development options"
  }
  const cwd = path.join(temp, "blood-smoke-fresh")
  const stats = new Map([[binary, regular(1)]])
  for (let dir = path.dirname(binary); dir !== root; dir = path.dirname(dir))
    stats.set(dir, { isDirectory: () => true })
  const contents = new Map()
  const images = new Map([
    ["--icons", icons],
    ["--frame", workspace]
  ])
  const results = new Map([
    ["--icons", { status: 0 }],
    ["--frame", { status: 0 }],
    ["--reader", { status: 2 }],
    ["--snapshot", { status: 2 }],
    ["--playground", { status: 2 }]
  ])
  const inspection = { status: 0, stdout: target.imports(), stderr: "" }
  const run = { cwd, calls: [], reads: [], removed: [], stats, images, results, inspection }
  const system = {
    tmpdir: () => temp,
    realpathSync: (file) => file,
    mkdtempSync: (prefix) => prefix + "fresh",
    rmSync(dir, options) {
      assert.equal(options.recursive, true)
      run.removed.push(dir)
    },
    lstatSync(file, options) {
      if (stats.has(file)) return stats.get(file)
      if (options?.throwIfNoEntry === false) return undefined
      throw new Error("Missing " + file)
    },
    readFileSync(file) {
      run.reads.push(file)
      return contents.get(file)
    },
    spawnSync(file, args, options) {
      run.calls.push({ file, args, options })
      if (file === tool) return inspection
      const [flag, name] = args
      const output = name && target.path.join(cwd, name)
      if (output && run.captureStat) stats.set(output, run.captureStat)
      if (images.has(flag)) {
        const bytes = images.get(flag)
        contents.set(output, bytes)
        stats.set(output, regular(bytes.length))
      }
      return results.get(flag)
    }
  }
  run.options = { root, platform, arch, env, system }
  return run
}

function regular(size, nlink = 1) {
  return { size, nlink, isFile: () => true }
}

function otool() {
  const appKit = "/System/Library/Frameworks/AppKit.framework/Versions/C/AppKit"
  return mac.binary + ":\n" + library(appKit) + library("/usr/lib/libc++.1.dylib")
}

function library(name) {
  return "\t" + name + " (compatibility version 1.0.0, current version 2345.1.0)\n"
}

function dumpbin(delayed) {
  const extra = []
  if (delayed !== undefined)
    extra.push("  Image has the following delay load dependencies:", "    " + delayed, "")
  return [
    "Dump of file " + windows.binary,
    "",
    "File Type: EXECUTABLE IMAGE",
    "",
    "  Image has the following dependencies:",
    "",
    "    KERNEL32.dll",
    "    USER32.dll",
    "    VCRUNTIME140.dll",
    "    MSVCP140_1.dll",
    "    api-ms-win-crt-runtime-l1-1-0.dll",
    "",
    ...extra,
    "  Summary",
    "",
    "        2000 .data",
    "       1A000 .text",
    ""
  ].join("\r\n")
}

function png(width, height, channels, options = {}) {
  const { sidebar = true, body = true, transparent = false, rows = height, filter = 2 } = options
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = channels === 3 ? 2 : 6
  const stride = width * channels + 1
  const pixels = Buffer.alloc(stride * rows)
  pixels.fill(255, 1, stride)
  const ink = Buffer.alloc(channels, 32)
  if (channels === 4) ink[3] = transparent ? 0 : 255
  if (sidebar) pixels.fill(ink, 1 + 40 * channels, 1 + 80 * channels)
  if (body) pixels.fill(ink, 1 + 420 * channels, 1 + 530 * channels)
  for (let row = 1; row < rows; row++) pixels[row * stride] = filter
  const data = deflateSync(pixels, { level: 1 })
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", data.subarray(0, 10)),
    chunk("IDAT", data.subarray(10)),
    chunk("IEND", Buffer.alloc(0))
  ])
}

function chunk(name, bytes) {
  const output = Buffer.alloc(bytes.length + 12)
  output.writeUInt32BE(bytes.length)
  output.write(name, 4)
  bytes.copy(output, 8)
  output.writeUInt32BE(crc32(output.subarray(4, -4)), output.length - 4)
  return output
}
