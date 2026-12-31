import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { join, resolve } from "node:path"

const revision = "dd0508ec4368bf7e22673e7a0da2216a6244d3b9"
const sha256 = "7aeeb6f587480147037b3cb18ad7db6fd474ceafd0dee0714c527d278d42584b"
const url = "https://codeload.github.com/851-labs/giftapfel/tar.gz/" + revision
const base = resolve(import.meta.dirname, "../../../tmp/blood")
const dialogs = join(import.meta.dirname, "dialogs")
const members = 'Workspace { members: ["pkg/*", "pkg/ui/*", "client"], toolchain: "0.0.26" }\n'

export function checkArchive(bytes) {
  if (createHash("sha256").update(bytes).digest("hex") !== sha256)
    throw new Error("Unexpected Giftapfel archive")
}

function archive() {
  mkdirSync(base, { recursive: true })
  const file = join(base, "giftapfel-" + revision + ".tar.gz")
  if (existsSync(file)) {
    const bytes = readFileSync(file)
    checkArchive(bytes)
    return bytes
  }
  const bytes = execFileSync(
    "/usr/bin/curl",
    ["--fail", "--silent", "--show-error", "--retry", "2", url],
    { maxBuffer: 10 * 1024 * 1024 }
  )
  checkArchive(bytes)
  const temp = mkdtempSync(join(base, "fetch-"))
  try {
    const path = join(temp, "archive")
    writeFileSync(path, bytes, { mode: 0o600 })
    renameSync(path, file)
  } finally {
    rmSync(temp, { force: true, recursive: true })
  }
  return bytes
}

function compiler(tool, cwd, args, stderr = "inherit") {
  return execFileSync(tool, args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, BLOOD_TOOLCHAIN: "local" },
    stdio: ["ignore", "pipe", stderr]
  })
}

export function fetchLocked(tool, cwd) {
  const frozen = ["--frozen", "pkg", "fetch"]
  try {
    compiler(tool, cwd, frozen, "pipe")
    return
  } catch (error) {
    if (!error.status) throw error
  }
  const file = join(cwd, "package.lock")
  const lock = readFileSync(file)
  let changed
  try {
    compiler(tool, cwd, ["pkg", "fetch"])
  } finally {
    changed = !existsSync(file) || !readFileSync(file).equals(lock)
    if (changed) writeFileSync(file, lock)
  }
  if (changed) throw new Error("Dependency fetch changed the Blood lock")
  compiler(tool, cwd, frozen)
}

function installDialogs(tool, root) {
  const staging = join(root, "dialogs")
  cpSync(dialogs, staging, { recursive: true })
  fetchLocked(tool, staging)
  const data = compiler(tool, staging, ["--frozen", "--json", "pkg", "info", "ui.desktop"])
  rmSync(staging, { recursive: true })
  const info = JSON.parse(data)
  if (!info.cached || info.name !== "ui.desktop" || !lstatSync(info.cache_path).isDirectory())
    throw new Error("The locked Blood desktop integration is unavailable")
  cpSync(info.cache_path, join(root, "pkg/ui/desktop"), {
    recursive: true,
    force: false,
    errorOnExist: true
  })
}

function install(tool, root) {
  const bytes = archive()
  const temp = mkdtempSync(join(base, "kit-"))
  try {
    const prefix = "giftapfel-" + revision + "/"
    const files = ["pkg", "package.lock", "LICENSE", "THIRD_PARTY_NOTICES.md"]
    execFileSync(
      "/usr/bin/tar",
      ["-xzf", "-", "--strip-components", "1", ...files.map((name) => prefix + name)],
      { cwd: temp, input: bytes }
    )
    installDialogs(tool, temp)
    writeFileSync(join(temp, "workspace.blood"), members)
    mkdirSync(join(temp, "client"))
    try {
      renameSync(temp, root)
    } catch (error) {
      if (
        !["EEXIST", "ENOTEMPTY"].includes(error.code) ||
        !existsSync(join(root, "workspace.blood"))
      )
        throw error
    }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

export function workspaceKey(command) {
  if (command === "test") return "client"
  if (command === "installed" || command === "check" || command === "lint") return command
  return "build"
}

export function workspace(tool, command) {
  const version = compiler(tool, dialogs, ["--version"])
  if (!/^blood 0\.0\.26\b/.test(version)) throw new Error("Giftapfel requires Blood 0.0.26 for Mac")
  const root = join(base, workspaceKey(command) + "-" + revision)
  if (!existsSync(root)) install(tool, root)
  return join(root, "client")
}

export function fetchKit(tool, cwd) {
  fetchLocked(tool, resolve(cwd, ".."))
}

export function kitNotices(cwd) {
  const files = ["LICENSE", "pkg/ui/LICENSE", "THIRD_PARTY_NOTICES.md"]
  const rights = files.map((file) => readFileSync(resolve(cwd, "..", file), "utf8"))
  return Buffer.from(["", "Giftapfel " + revision, ...rights].join("\n\n"))
}

export function kitArgs(args) {
  const [mode, command, ...options] = args
  if (command === "build") {
    if (options.includes("codevisor.preview.main")) return args
    return [mode, command, ...options, "codevisor.main"]
  }
  return [mode, command, ".", ...options]
}
