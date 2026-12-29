import { spawnSync } from "node:child_process"
import { lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { posix, win32 } from "node:path"

import { decodePng } from "./png.mjs"

const host = { spawnSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, tmpdir }
const inspectTimeout = 30_000
const renderTimeout = 90_000
const rejectTimeout = 10_000
const maxImageBytes = 8 * 1024 * 1024
const captures = [
  { flag: "--icons", name: "icons.png", width: 1120, height: 760, sidebar: 200 },
  { flag: "--frame", name: "workspace.png", width: 1280, height: 820, sidebar: 270 }
]

export function smokeBlood({
  root = process.cwd(),
  platform = process.platform,
  arch = process.arch,
  env = process.env,
  system = host,
  local = false
} = {}) {
  const target = previewTarget(`${platform}-${arch}`, env)
  const checkout = system.realpathSync(root)
  const binary = stagedBinary(system, checkout, target)
  const cwd = scratchDirectory(system, checkout, target.path)
  try {
    const run = runner(system, cwd)
    inspectImports(run, target, binary)

    const environment = target.environment(cwd)
    const launch = (args, timeout, status) => run(binary, args, environment, timeout, status)
    exercisePreview(system, launch, cwd, target.path)
    if (local) {
      if (platform !== "darwin") throw new Error("Expected macOS")
      const contents = target.path.dirname(target.path.dirname(binary))
      for (const side of ["Helpers/CodevisorReader", "Frameworks/BloodImaging.node"])
        inspectImports(run, target, target.path.join(contents, side))
      launch(["--interactive"], rejectTimeout, 2)
      launch(["--sanity"], renderTimeout, local === "signed" ? 0 : 3)
    }
    return binary
  } finally {
    system.rmSync(cwd, { recursive: true, force: true, maxRetries: 3 })
  }
}

function previewTarget(target, env) {
  if (target === "darwin-arm64") {
    return {
      path: posix,
      directories: ["Codevisor Blood.app", "Contents", "MacOS"],
      executable: "Codevisor Blood",
      inspector: "/usr/bin/otool",
      flags: ["-L"],
      tools: { PATH: "/usr/bin:/bin", LC_ALL: "C" },
      verify: checkMacImports,
      environment: (cwd) => ({ HOME: cwd, TMPDIR: cwd, PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" })
    }
  }
  if (target !== "win32-x64") throw new Error(`Unsupported Blood preview target: ${target}`)

  const { SystemRoot, VCToolsInstallDir } = env
  const configured = win32.isAbsolute(SystemRoot ?? "") && win32.isAbsolute(VCToolsInstallDir ?? "")
  if (!configured) throw new Error("Run the Blood smoke check in the vcvars64 environment")
  const tools = win32.join(VCToolsInstallDir, "bin", "Hostx64", "x64")
  const windows = win32.join(SystemRoot, "System32")
  return {
    path: win32,
    directories: [],
    executable: "Codevisor Blood.exe",
    inspector: win32.join(tools, "dumpbin.exe"),
    flags: ["/dependents", "/nologo"],
    tools: { SystemRoot, PATH: `${tools};${windows}`, VSLANG: "1033" },
    verify: checkWindowsImports,
    environment: (cwd) => ({
      SystemRoot,
      WINDIR: SystemRoot,
      PATH: windows,
      TEMP: cwd,
      TMP: cwd,
      USERPROFILE: cwd,
      APPDATA: cwd,
      LOCALAPPDATA: cwd,
      BLOOD_UI_FORCE_WARP: "1"
    })
  }
}

function stagedBinary(system, root, { path, directories, executable }) {
  let directory = root
  for (const part of ["dist", "blood", ...directories]) {
    directory = path.join(directory, part)
    if (!system.lstatSync(directory).isDirectory())
      throw new Error(`Expected a staged directory: ${directory}`)
  }
  const binary = path.join(directory, executable)
  const info = system.lstatSync(binary)
  const regular = info.isFile() && info.size > 0 && info.nlink === 1
  if (!regular) throw new Error(`Expected a staged executable: ${binary}`)
  return binary
}

function scratchDirectory(system, root, path) {
  const temp = system.realpathSync(system.tmpdir())
  const relative = path.relative(root.toLowerCase(), temp.toLowerCase())
  const outside =
    path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep)
  if (!outside) throw new Error("Blood smoke requires a temporary directory outside the checkout")
  return system.mkdtempSync(path.join(temp, "blood-smoke-"))
}

function runner(system, cwd) {
  return (file, args, env, timeout, expected = 0) => {
    const result = system.spawnSync(file, args, {
      cwd,
      env,
      timeout,
      killSignal: "SIGKILL",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8"
    })
    if (result.error) throw result.error
    const failed = result.signal || result.status !== expected
    if (failed)
      throw new Error(
        `${file} ${args[0]} returned ${result.signal ?? result.status}, expected ${expected}`
      )
    return result
  }
}

function inspectImports(run, { inspector, flags, tools, verify }, binary) {
  const { stdout, stderr } = run(inspector, [...flags, binary], tools, inspectTimeout)
  if (stderr.trim()) throw new Error(`${inspector} reported: ${stderr.trim()}`)
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  verify(lines, binary)
}

const systemLibrary =
  /^\/(?:usr\/lib|System\/Library\/Frameworks)\/(?:[\w+][\w.+-]*\/)*[\w+][\w.+-]*$/
const libraryVersion =
  /^([^\s]+) \(compatibility version \d+\.\d+\.\d+, current version \d+\.\d+\.\d+(?:, weak)?\)$/

function checkMacImports([header, ...imports], binary) {
  const valid = header === binary + ":" && imports.length > 0
  if (!valid) throw new Error("Missing or invalid otool dependency list")
  for (const line of imports) {
    const library = libraryVersion.exec(line)?.[1]
    if (!systemLibrary.test(library)) throw new Error(`Unexpected macOS import: ${line}`)
  }
}

const systemDlls = new Set(
  `advapi32 bcrypt bcryptprimitives cabinet cfgmgr32 comctl32 comdlg32 crypt32 d2d1 d3d11 d3d12
   d3dcompiler_47 dcomp dnsapi dwmapi dwrite dxgi gdi32 gdiplus imm32 iphlpapi kernel32
   kernelbase msimg32 msvcrt ncrypt normaliz ntdll ole32 oleacc oleaut32 powrprof propsys rpcrt4
   secur32 setupapi shcore shell32 shlwapi ucrtbase uiautomationcore user32
   userenv usp10 uxtheme version windowscodecs winhttp winmm wintrust ws2_32 wtsapi32
   concrt140 msvcp140 msvcp140_1 msvcp140_2 msvcp140_atomic_wait msvcp140_codecvt_ids
   vcomp140 vcruntime140 vcruntime140_1 vcruntime140_threads`
    .split(/\s+/)
    .map((name) => name + ".dll")
)
const apiSet =
  /^(?:api-ms-win-(?:core|crt)|ext-ms-win-(?:ntuser|gdi))-(?:[a-z0-9]+-)+l\d+-\d+-\d+\.dll$/

function checkWindowsImports([file, type, header, ...lines], binary) {
  const valid =
    file === "Dump of file " + binary &&
    type === "File Type: EXECUTABLE IMAGE" &&
    header === "Image has the following dependencies:"
  if (!valid) throw new Error("Missing or invalid dumpbin dependency list")

  const summary = lines.indexOf("Summary")
  const sizes = lines.slice(summary + 1)
  const complete =
    summary > 0 && sizes.length > 0 && sizes.every((line) => /^[\da-f]+\s+[.\w$-]+$/i.test(line))
  if (!complete) throw new Error("Invalid or incomplete dumpbin summary")

  const imports = lines.slice(0, summary)
  const delay = imports.indexOf("Image has the following delay load dependencies:")
  if (delay === -1) return checkDlls(imports)
  checkDlls(imports.slice(0, delay))
  checkDlls(imports.slice(delay + 1))
}

function checkDlls(imports) {
  if (!imports.length) throw new Error("Empty dumpbin dependency list")
  for (const name of imports) {
    const dll = name.toLowerCase()
    const allowed = systemDlls.has(dll) || apiSet.test(dll)
    if (!allowed) throw new Error(`Unexpected Windows import: ${name}`)
  }
}

function exercisePreview(system, launch, cwd, path) {
  for (const capture of captures) render(system, launch, path.join(cwd, capture.name), capture)
  for (const flag of ["--reader", "--snapshot", "--playground"]) launch([flag], rejectTimeout, 2)
}

export function smokeLinux(binary, cwd, environment) {
  const run = runner(host, cwd)
  exercisePreview(
    host,
    (args, timeout, status) => {
      const { stderr } = run(binary, args, environment, timeout, status)
      if (stderr.trim()) throw new Error(`Blood ${args[0]} reported: ${stderr.trim()}`)
    },
    cwd,
    posix
  )
}

function render(system, launch, output, capture) {
  if (system.lstatSync(output, { throwIfNoEntry: false }))
    throw new Error(`Unexpected existing capture: ${output}`)
  launch([capture.flag, capture.name], renderTimeout, 0)

  const info = system.lstatSync(output)
  const valid = info.isFile() && info.nlink === 1 && info.size > 0 && info.size <= maxImageBytes
  if (!valid) throw new Error(`Expected a regular Blood capture: ${output}`)

  const bytes = system.readFileSync(output)
  const pixels = decodePng(bytes, capture)
  checkLayout(pixels, capture)
}

function checkLayout({ buffer, stride, channels }, { name, width, height, sidebar }) {
  let sidebarInk = 0
  let bodyInk = 0
  let background = 0
  const headerHeight = 90
  const gutter = 8
  for (let y = headerHeight; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * stride + 1 + x * channels
      const transparent = channels === 4 && buffer[i + 3] < 200
      if (transparent) continue
      const light = (buffer[i] + buffer[i + 1] + buffer[i + 2]) / 3
      if (light > 225) background++
      if (light >= 150) continue
      if (x < sidebar - gutter) sidebarInk++
      if (x >= sidebar + gutter) bodyInk++
    }
  }
  const visible = background > (width * height) / 2 && sidebarInk >= 100 && bodyInk >= 500
  if (!visible)
    throw new Error(
      `Invalid ${name} layout (background ${background}, sidebar ${sidebarInk}, body ${bodyInk})`
    )
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) smokeBlood()
