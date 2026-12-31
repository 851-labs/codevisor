import { execFileSync } from "node:child_process"
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync
} from "node:fs"
import { dirname, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

import { unpackZig, zigRelease } from "../../../packages/devtools/src/blood-release.ts"

const REPOSITORY = process.env.GHOSTTY_REPOSITORY ?? "https://github.com/ghostty-org/ghostty.git"
const MACHINES = { arm64: "aarch64", x64: "x86_64" }
const SYSTEMS = { darwin: "macos", linux: "linux-gnu", win32: "windows-msvc" }
const LIBRARY = process.platform === "win32" ? "ghostty-vt-static.lib" : "libghostty-vt.a"

export async function ghosttyLibrary(repo, output) {
  const ref = readFileSync(join(repo, "packages/terminal/resources/GHOSTTY-VT-REF"), "utf8").trim()
  const target = `${MACHINES[process.arch]}-${SYSTEMS[process.platform]}`
  const built = join(output, "ghostty-vt", `${ref}-${target}`)
  if (!existsSync(built)) await buildInto(built, ref, target)
  return built
}

async function buildInto(built, ref, target) {
  mkdirSync(dirname(built), { recursive: true })
  const work = mkdtempSync(join(dirname(built), "build-"))
  try {
    const zig = await pinnedZig(work)
    const source = join(work, "source")
    fetchSource(source, ref)
    const prefix = join(work, "out")
    const settings = [`-Dtarget=${target}`, "-Doptimize=ReleaseFast", "-p", prefix]
    if (process.env.ZIG_LIBC) settings.push("--libc", process.env.ZIG_LIBC)
    if (process.env.CODEVISOR_BUILD_CORES) settings.push(`-j${process.env.CODEVISOR_BUILD_CORES}`)
    run(zig, ["build", "-Demit-lib-vt", ...settings], source, {
      ...process.env,
      ZIG_GLOBAL_CACHE_DIR: join(work, "zig-cache")
    })
    await publish(staged(work, prefix), built)
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 5 })
  }
}

async function publish(ready, built) {
  for (let attempt = 0; ; attempt++) {
    try {
      return renameSync(ready, built)
    } catch (error) {
      if (existsSync(built)) return
      if (process.platform !== "win32" || attempt >= 10 || !["EPERM", "EBUSY"].includes(error.code))
        throw error
      await delay(100 * (attempt + 1))
    }
  }
}

async function pinnedZig(work) {
  const release = zigRelease()
  const installed = process.env.ZIG ?? "zig"
  if (versionOf(installed) === release.version) return installed

  const folder = join(work, "zig")
  mkdirSync(folder)
  return unpackZig(release, folder)
}

function versionOf(zig) {
  try {
    return execFileSync(zig, ["version"], { encoding: "utf8" }).trim()
  } catch {
    return "none"
  }
}

function fetchSource(source, ref) {
  mkdirSync(source)
  run("git", ["init", "-q"], source)
  if (process.platform === "win32") {
    run("git", ["config", "core.longpaths", "true"], source)
    run("git", ["config", "core.autocrlf", "false"], source)
  }
  run("git", ["fetch", "-q", "--depth", "1", REPOSITORY, ref], source)
  run("git", ["checkout", "-q", "FETCH_HEAD"], source)
}

function staged(work, prefix) {
  const ready = join(work, "ready")
  mkdirSync(ready)
  const name = process.platform === "win32" ? "ghostty-vt.lib" : LIBRARY
  copyFileSync(join(prefix, "lib", LIBRARY), join(ready, name))
  copyFileSync(join(work, "source/LICENSE"), join(ready, "LICENSE"))
  cpSync(join(prefix, "include"), join(ready, "include"), { recursive: true })
  return ready
}

function run(program, args, cwd, env = process.env) {
  execFileSync(program, args, { cwd, env, stdio: "inherit" })
}
