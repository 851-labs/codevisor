import { execFileSync } from "node:child_process"
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"

import { unpackZig, zigRelease } from "../../../packages/devtools/src/blood-release.ts"
import { sharedNativeLibrary } from "../../../packages/devtools/src/native-library-store.ts"
import { MACHINE } from "./target.mjs"

const REPOSITORY = process.env.GHOSTTY_REPOSITORY ?? "https://github.com/ghostty-org/ghostty.git"
const SYSTEMS = { darwin: "macos", linux: "linux-gnu.2.28", win32: "windows-msvc" }
const LIBRARY = process.platform === "win32" ? "ghostty-vt-static.lib" : "libghostty-vt.a"

export async function ghosttyLibrary(repo, output) {
  const ref = readFileSync(join(repo, "packages/terminal/resources/GHOSTTY-VT-REF"), "utf8").trim()
  const target = `${MACHINE}-${SYSTEMS[process.platform]}`
  return sharedNativeLibrary({
    name: "ghostty-vt",
    key: `${ref}-${target}`,
    build: (folder) => buildInto(folder, output, ref, target)
  })
}

async function buildInto(folder, output, ref, target) {
  console.error("Building the terminal library once for every checkout on this computer")
  mkdirSync(output, { recursive: true })
  const work = mkdtempSync(join(output, "ghostty-vt-"))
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
    copyLibrary(folder, source, prefix)
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 5 })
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

function copyLibrary(folder, source, prefix) {
  const name = process.platform === "win32" ? "ghostty-vt.lib" : LIBRARY
  copyFileSync(join(prefix, "lib", LIBRARY), join(folder, name))
  copyFileSync(join(source, "LICENSE"), join(folder, "LICENSE"))
  cpSync(join(prefix, "include"), join(folder, "include"), { recursive: true })
}

function run(program, args, cwd, env = process.env) {
  execFileSync(program, args, { cwd, env, stdio: "inherit" })
}
