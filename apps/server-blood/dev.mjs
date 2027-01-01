import { spawnSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync } from "node:fs"
import { delimiter, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { ensureBlood } from "../../packages/devtools/src/blood-artifact.ts"
import { bloodPace, queueThisScript } from "../../packages/devtools/src/cpu-queue.ts"
import { ghosttyLibrary } from "./native/ghostty.mjs"
import { netLibrary } from "./native/net.mjs"
import { quickjsSources } from "./native/quickjs.mjs"
import { ARCH, IS_CROSS } from "./native/target.mjs"
import { windowsFrames } from "./native/windows/frames.mjs"

await queueThisScript({ pace: bloodPace(process.argv.slice(2)) })

const cwd = fileURLToPath(new URL(".", import.meta.url))
const repo = resolve(cwd, "../..")
const output = join(repo, IS_CROSS ? `tmp/blood-server-${ARCH}` : "tmp/blood-server")
const { tool, environment: blooded } = await ensureBlood("server")

const PROGRAMS = {
  "codevisor-server": "server.app.main",
  "codevisor-runner": "server.runner.main",
  "codevisor-tooldesk": "server.tooldesk.main",
  "codevisor-desk": "server.desk.main"
}

const [command = "test", ...given] = process.argv.slice(2)
const environment = await environmentFor(command)
run(["pkg", "fetch"], "ignore")
if (command === "check") refuseHiddenStates()
if (command === "programs") await buildPrograms(given)
else if ((command === "test" || command === "check") && given.length === 0) blood([command, "."])
else blood([command, ...given])

async function buildPrograms(options) {
  const isRelease = options.includes("--release")
  const names = options.filter((option) => !option.startsWith("--"))
  const programs = names.length > 0 ? names : Object.keys(PROGRAMS)
  if (process.platform === "win32") {
    const { copyWindowsRuntime } = await import("./native/windows/library.mjs")
    copyWindowsRuntime(join(output, "bin"))
    if (programs.includes("codevisor-runner")) {
      const { stagePageTool } = await import("./release/pages.mjs")
      const node = join(output, "runtime/node")
      mkdirSync(node, { recursive: true })
      copyFileSync(process.execPath, join(node, "node.exe"))
      stagePageTool(repo, cwd, output)
    }
  }
  if (process.platform === "win32" && programs.includes("codevisor-server")) {
    const { buildBrowserHost, buildDesktop, compile } =
      await import("../../scripts/windows-helper-compiler.mjs")
    compile(
      "processes",
      "",
      "codevisor-processes.exe",
      ["System.Management", "System.Web.Extensions"],
      join(output, "bin")
    )
    buildDesktop(join(output, "bin"))
    buildBrowserHost(join(output, "bin"))
  }
  if (
    process.platform === "win32" &&
    programs.some((name) => name === "codevisor-server" || name === "codevisor-tooldesk")
  ) {
    blood([
      "build",
      "server.sandbox.main",
      ...(isRelease ? [] : ["--dev"]),
      "-o",
      join(output, "bin", "codevisor-sandbox.exe")
    ])
  }
  for (const name of programs) buildProgram(name, isRelease)
}

function buildProgram(name, isRelease) {
  const entry = PROGRAMS[name]
  if (entry === undefined) throw new Error(`Unknown program ${name}`)
  const program = isRelease ? name : `${name}-dev`
  const file = join(output, "bin", process.platform === "win32" ? `${program}.exe` : program)
  const target = IS_CROSS ? ["--target", `linux-${ARCH}`] : []
  const symbols = process.platform === "win32" && name === "codevisor-server"
  const flags = isRelease ? [] : ["--dev"]
  if (symbols && isRelease) flags.push("--symbols")
  blood(["build", entry, ...flags, ...target, "-o", file])
  if (symbols) windowsFrames(file)
}

function refuseHiddenStates() {
  const style = spawnSync(shell(), ["b", "style", "--server"], { cwd: repo, stdio: "inherit" })
  if (style.error) throw style.error
  if (style.status !== 0) process.exit(style.status ?? 1)
}

function shell() {
  if (process.platform !== "win32") return "sh"
  const besideGit = (process.env.PATH ?? "").split(delimiter).flatMap((folder) => {
    if (!existsSync(join(folder, "git.exe"))) return []
    return [join(folder, "../bin/sh.exe"), join(folder, "../../bin/sh.exe")]
  })
  const usual = join(process.env.ProgramFiles ?? "C:/Program Files", "Git/bin/sh.exe")
  const found = [...besideGit, usual].find((path) => existsSync(path))
  if (found === undefined) throw new Error("dev.mjs check needs Git for Windows: its sh runs ./b")
  return found
}

function blood(words) {
  run(["--frozen", ...words], "inherit")
}

function run(words, spoken) {
  const child = spawnSync(tool, words, {
    cwd,
    stdio: ["inherit", spoken, "inherit"],
    env: environment
  })
  if (child.error) throw child.error
  if (child.status !== 0) process.exit(child.status ?? 1)
}

async function environmentFor(name) {
  if (name === "check") return { ...process.env, ...blooded }
  return nativeEnvironment()
}

async function nativeEnvironment() {
  if (process.platform === "win32") {
    const { windowsEnvironment } = await import("./native/windows/library.mjs")
    return windowsEnvironment(repo, output, blooded)
  }
  const { nativeLibrary } = await import("./native/library.mjs")
  const compiler = await cCompiler()
  const ghostty = await ghosttyLibrary(repo, output)
  const net = await netLibrary(repo, output, compiler)
  const quickjs = await quickjsSources(output)
  const native = await nativeLibrary({ cwd, repo, output, compiler, ghostty, net, quickjs })
  const libraries = [native, ghostty, net, process.env.LIBRARY_PATH]
  return {
    ...process.env,
    ...blooded,
    ...(await portableOnLinux(compiler)),
    LIBRARY_PATH: libraries.filter(Boolean).join(":")
  }
}

async function portableOnLinux(compiler) {
  if (process.platform !== "linux") return {}
  const { portable } = await import("./native/linux-compiler.mjs")
  return portable(compiler)
}

async function cCompiler() {
  if (process.platform !== "linux") return "cc"
  const { linuxCompiler } = await import("./native/linux-compiler.mjs")
  return linuxCompiler(output)
}
