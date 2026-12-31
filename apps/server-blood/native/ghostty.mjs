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

const REPOSITORY = process.env.GHOSTTY_REPOSITORY ?? "https://github.com/ghostty-org/ghostty.git"
const ZIG_VERSION = "0.16.0"
const MACHINES = { arm64: "aarch64", x64: "x86_64" }
const SYSTEMS = { darwin: "macos", linux: "linux-gnu" }

export function ghosttyLibrary(repo, output) {
  const ref = readFileSync(join(repo, "packages/terminal/resources/GHOSTTY-VT-REF"), "utf8").trim()
  const target = `${MACHINES[process.arch]}-${SYSTEMS[process.platform]}`
  const built = join(output, "ghostty-vt", `${ref}-${target}`)
  if (!existsSync(built)) buildInto(built, ref, target)
  return built
}

function buildInto(built, ref, target) {
  const zig = usableZig()
  mkdirSync(dirname(built), { recursive: true })
  const work = mkdtempSync(`${built}-`)
  try {
    const source = join(work, "source")
    fetchSource(source, ref)
    const prefix = join(work, "out")
    run(
      zig,
      ["build", "-Demit-lib-vt", `-Dtarget=${target}`, "-Doptimize=ReleaseFast", "-p", prefix],
      source
    )
    renameSync(staged(work, prefix), built)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

function usableZig() {
  const zig = process.env.ZIG ?? "zig"
  const found = versionOf(zig)
  if (found === ZIG_VERSION) return zig
  throw new Error(
    `Building Ghostty's terminal engine needs Zig ${ZIG_VERSION} (found ${found}). Set ZIG to it.`
  )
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
  run("git", ["fetch", "-q", "--depth", "1", REPOSITORY, ref], source)
  run("git", ["checkout", "-q", "FETCH_HEAD"], source)
}

function staged(work, prefix) {
  const ready = join(work, "ready")
  mkdirSync(ready)
  copyFileSync(join(prefix, "lib/libghostty-vt.a"), join(ready, "libghostty-vt.a"))
  copyFileSync(join(work, "source/LICENSE"), join(ready, "LICENSE"))
  cpSync(join(prefix, "include"), join(ready, "include"), { recursive: true })
  return ready
}

function run(program, args, cwd) {
  execFileSync(program, args, { cwd, stdio: "inherit" })
}
