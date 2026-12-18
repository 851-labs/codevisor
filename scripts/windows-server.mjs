import { execFileSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { createRequire } from "node:module"
import { basename, dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"

import { workspaceDirectories } from "./dev-container-natives.mjs"

const root = fileURLToPath(new URL("..", import.meta.url))
const target = "win32-x64"
const checkSql = "SELECT 1"
const run = (program, args, cwd = root, env = process.env) =>
  execFileSync(program, args, { cwd, env, stdio: "inherit" })

const server = join(root, "apps", "server")
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
const workspaces = await workspaceDirectories(root, manifest.workspaces)
const plugins = workspaces.filter((path) => dirname(path) === join(root, "plugins"))

const compile = async () => {
  const { ensureNodeAddon } = await import("../packages/devtools/src/net-artifact.ts")
  await ensureNodeAddon(root, process.env, target)
  for (const workspace of [server, ...plugins]) run("bun", ["run", "--cwd", workspace, "build"])
}

const runtimeWorkspaces = () => {
  const packages = workspaces.map((directory) => ({
    directory,
    ...JSON.parse(readFileSync(join(directory, "package.json"), "utf8"))
  }))
  const included = new Set([server])
  for (const directory of plugins) {
    const descriptor = join(directory, "server.json")
    const meta = existsSync(descriptor)
      ? JSON.parse(readFileSync(descriptor, "utf8"))._meta
      : undefined
    if (!meta?.["dev.codevisor/plugin"]?.devOnly) included.add(directory)
  }
  for (const directory of included) {
    const pkg = packages.find((candidate) => candidate.directory === directory)
    for (const dep of packages) {
      if (pkg.dependencies?.[dep.name] || pkg.optionalDependencies?.[dep.name])
        included.add(dep.directory)
    }
  }
  return included
}

const compiledFiles = (workspace, directory) => {
  const source = join(workspace, "src")
  const files = []
  for (const entry of readdirSync(source, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const path = relative(source, join(entry.parentPath, entry.name))
    const emitted = path.replace(/\.([mc]?)tsx?$/, ".$1js")
    if (!/\.(?:[mc]?js|json)$/.test(emitted)) continue
    if (existsSync(join(workspace, "dist", emitted))) {
      files.push(directory + "/dist/" + emitted.replaceAll("\\", "/"))
    }
  }
  return files
}

const packInputs = () => {
  const output = join(root, "tmp", "windows-inputs.tar.gz")
  mkdirSync(dirname(output), { recursive: true })
  const files = [
    "package.json",
    "bun.lock",
    "patches",
    "apps/server/test/windows",
    "scripts/windows-server.mjs",
    "scripts/setup-windows.ps1",
    "scripts/windows-links.mjs",
    "scripts/release/prepare-windows.ps1",
    "scripts/WindowsArguments.cs",
    "scripts/build-windows-helpers.mjs",
    "scripts/dev-container-natives.mjs",
    "apps/server/WINDOWS.md",
    "packages/net/native/win32-x64/codevisor_net.node",
    "packages/automation/windows",
    "packages/adapter-opencode/windows",
    "packages/processes/windows"
  ]
  for (const filename of readdirSync(join(root, "plugins"))) {
    if (filename.endsWith(".json")) files.push("plugins/" + filename)
  }
  const included = runtimeWorkspaces()
  for (const workspace of workspaces) {
    const directory = relative(root, workspace).replaceAll("\\", "/")
    files.push(directory + "/package.json")
    if (!included.has(workspace)) continue
    files.push(...compiledFiles(workspace, directory))
    for (const name of ["resources", "server.json"]) {
      if (existsSync(join(workspace, name))) files.push(directory + "/" + name)
    }
  }
  const stage = mkdtempSync(join(dirname(output), "windows-version-"))
  try {
    const metadata = releaseFiles(stage)
    compress(files, output, metadata)
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
  return output
}

const releaseFiles = (stage) => {
  const version = process.env.CODEVISOR_VERSION
  if (!version) return []
  const folder = "apps/server/dist"
  const metadata = {
    version,
    buildNumber: Number(process.env.CODEVISOR_BUILD_NUMBER ?? 1),
    sourceRevision: process.env.CODEVISOR_SOURCE_REVISION ?? "unknown",
    target: "windows-x64"
  }
  const runtime = join(stage, folder)
  mkdirSync(runtime, { recursive: true })
  run(process.execPath, ["scripts/release/installed-oauth-clients.mjs", runtime])
  writeFileSync(join(stage, folder, "VERSION"), version + "\n")
  writeFileSync(join(stage, folder, "BUILD.json"), JSON.stringify(metadata) + "\n")
  return ["-C", stage, ...readdirSync(runtime).map((name) => folder + "/" + name)]
}

const compress = (files, output, metadata) => {
  execFileSync(
    process.platform === "win32" ? join(process.env.SystemRoot, "System32", "tar.exe") : "tar",
    [
      "-czf",
      output,
      "--exclude=*.map",
      "--exclude=*.d.ts",
      "--exclude=*.d.mts",
      "--exclude=*.test.js",
      "--exclude=*.test.mjs",
      "--exclude=*.exe",
      "--exclude=.DS_Store",
      "--null",
      "-T",
      "-",
      ".node-version",
      ...metadata
    ],
    {
      cwd: root,
      env: { ...process.env, COPYFILE_DISABLE: "1" },
      input: files.toSorted().join("\0") + "\0",
      stdio: ["pipe", "inherit", "inherit"]
    }
  )
}

const requireWindows = () => {
  if (process.platform !== "win32" || process.arch !== "x64")
    throw new Error("Use x64 Node on Windows for this command.")
  const pinned = readFileSync(join(root, ".node-version"), "utf8").trim()
  if (process.versions.node.split(".")[0] !== pinned.split(".")[0])
    throw new Error("Install Node " + pinned + " for Codevisor's native dependencies.")
  run("git", ["--version"])
}

const verifyRuntime = async () => {
  const require = createRequire(join(server, "package.json"))
  const sqlite = require("better-sqlite3")
  const checkDatabase = () => {
    const database = new sqlite(":memory:")
    try {
      database.prepare(checkSql).get()
    } finally {
      database.close()
    }
  }
  try {
    checkDatabase()
  } catch {
    const packagePath = require.resolve("better-sqlite3/package.json")
    const prebuild = createRequire(packagePath).resolve("prebuild-install/bin.js")
    run(process.execPath, [prebuild], dirname(packagePath))
    checkDatabase()
  }
  const ffmpeg = require("ffmpeg-static")
  if (!ffmpeg) throw new Error("No compatible FFmpeg runtime found.")
  if (!existsSync(ffmpeg)) {
    const installer = require.resolve("ffmpeg-static/install.js")
    run(process.execPath, [installer], dirname(installer))
  }
  execFileSync(ffmpeg, ["-version"], { stdio: "ignore" })
  const sharp = require("sharp")
  await sharp({ create: { width: 1, height: 1, channels: 3, background: "black" } })
    .png()
    .toBuffer()
  const terminal = createRequire(join(root, "packages", "terminal", "package.json"))
  terminal("node-pty")
  const { loadNet } = await import("../packages/net/dist/index.js")
  loadNet().endpointIdForSecretKey("01".repeat(32))
}

const prepare = async () => {
  run(process.execPath, ["scripts/build-windows-helpers.mjs"])
  await verifyRuntime()
}

const installLaunchers = () => {
  const bin = join(root, "bin")
  mkdirSync(bin, { recursive: true })
  const entries = {
    "codevisor-server": "main",
    "codevisor-terminal-proxy": "terminal-proxy",
    codevisor: "cli"
  }
  for (const [name, entry] of Object.entries(entries)) {
    const lines = [
      "@echo off",
      "setlocal",
      'set "root=%~dp0.."',
      'set "PATH=%root%\\runtime\\node;%root%\\runtime\\bun;%root%\\runtime\\git\\cmd;%PATH%"',
      'set "node=node.exe"',
      'if exist "%root%\\runtime\\node\\node.exe" set "node=%root%\\runtime\\node\\node.exe"',
      `"%node%" "%root%\\apps\\server\\dist\\windows-launcher.js" ${entry} %*`,
      ""
    ]
    writeFileSync(join(bin, name + ".cmd"), lines.join("\r\n"))
  }
}

const [action, ...args] = process.argv.slice(2)
switch (action) {
  case "build":
    await compile()
    requireWindows()
    run("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      "scripts/release/package-windows.ps1",
      packInputs()
    ])
    break
  case "inputs":
    await compile()
    console.log(packInputs())
    break
  case "prepare":
    requireWindows()
    if (existsSync(join(server, "src")))
      throw new Error("Only prepare an isolated Windows runtime.")
    run("bun", [
      "install",
      "--production",
      "--frozen-lockfile",
      "--ignore-scripts",
      "--filter",
      "@codevisor/server",
      "--filter",
      "./plugins/*",
      "--linker",
      "hoisted"
    ])
    await prepare()
    installLaunchers()
    run(process.execPath, ["scripts/windows-links.mjs", "collect"])
    console.log("Windows server ready. Start it with .\\bin\\codevisor-server.cmd serve")
    break
  case "dev":
    requireWindows()
    await compile()
    await prepare()
    run("bun", ["run", "--cwd", server, "start", ...args], root, {
      CODEVISOR_DATA_DIR: join(root, "tmp", "windows-data"),
      CODEVISOR_LOGS_DIR: join(root, "tmp", "windows-logs"),
      CODEVISOR_WORKTREES_ROOT: join(root, "tmp", "windows-worktrees"),
      CODEVISOR_DEV_WORKTREE: basename(root),
      ...process.env
    })
    break
  default:
    throw new Error("Expected dev, build, inputs, or prepare")
}
