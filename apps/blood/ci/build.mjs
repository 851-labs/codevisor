import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { appendFileSync, mkdirSync, readdirSync, readFileSync } from "node:fs"
import { isAbsolute, join, resolve } from "node:path"

import { smokeBlood } from "./smoke.mjs"

const client = resolve("apps/blood")
const scripts = join(client, "ci")
const sdk = process.env.BLOOD_BIN
const distribution = resolve("dist/blood")
const packages = resolve("dist/preview")
const windows = process.platform === "win32"

function run(executable, args, cwd = process.cwd()) {
  execFileSync(executable, args, { cwd, stdio: "inherit" })
}

export function dependencies() {
  if (!sdk || !isAbsolute(sdk)) throw new Error("Run the Blood installer first")
  const lockfile = join(client, "package.lock")
  const locked = readFileSync(lockfile)
  run(sdk, ["--version"])
  if (process.platform === "darwin") return
  run(sdk, ["pkg", "fetch"], client)
  if (!readFileSync(lockfile).equals(locked))
    throw new Error("Dependency fetch changed the Blood lock")
  run(sdk, ["--frozen", "pkg", "fetch"], client)
}

function test() {
  const tests = readdirSync(scripts)
    .filter((name) => name.endsWith(".test.mjs"))
    .map((name) => join(scripts, name))
  if (process.platform === "darwin")
    tests.push(
      join(client, "mac/app-source.test.mjs"),
      join(client, "mac/giftapfel.test.mjs"),
      join(client, "terminal-stream.test.mjs")
    )
  if (windows)
    tests.push(join(client, "windows-build.test.mjs"), join(client, "windows-smoke.test.mjs"))
  run(process.execPath, [
    "--test",
    ...tests,
    join(client, "dev-build.test.mjs"),
    join(client, "build-syntax.test.mjs")
  ])
  run(process.execPath, [join(client, "dev.mjs"), "lint"])
  run(process.execPath, [join(client, "dev.mjs"), "test"])
}

function build() {
  run(process.execPath, [join(client, "dev.mjs"), "preview", "--build-only"])
  run(process.execPath, [join(scripts, "stage.mjs")])
}

function archive() {
  mkdirSync(packages)
  const name = windows ? "Codevisor-Blood-Windows-x64.zip" : "unsigned-macOS-arm64.zip"
  const path = join(packages, name)
  if (windows) {
    const tar = join(process.env.SystemRoot, "System32", "tar.exe")
    run(tar, ["--format=zip", "-cf", path, ...readdirSync(distribution)], distribution)
  } else {
    run(
      "/usr/bin/ditto",
      ["--norsrc", "-c", "-k", "--keepParent", "Codevisor Blood.app", path],
      distribution
    )
  }
  const extracted = resolve("dist/reopened")
  const contents = join(extracted, "dist", "blood")
  mkdirSync(contents, { recursive: true })
  if (windows) {
    run(join(process.env.SystemRoot, "System32", "tar.exe"), ["-xf", path, "-C", contents])
  } else {
    run("/usr/bin/ditto", ["-x", "-k", path, contents])
  }
  smokeBlood({ root: extracted })
  const sha256 = createHash("sha256").update(readFileSync(path)).digest("hex")
  console.log(name, sha256)
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `sha256=${sha256}\nattempt=${process.env.GITHUB_RUN_ATTEMPT}\n`
    )
  }
}

export function checkClient() {
  dependencies()
  test()
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  checkClient()
  build()
  archive()
}
