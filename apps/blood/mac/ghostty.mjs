import { execFileSync } from "node:child_process"
import { hash } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { join } from "node:path"

const version = "b40acce58dcf"
const release =
  "https://github.com/Lakr233/libghostty-spm/releases/download/upstream." +
  version +
  "/GhosttyKit.xcframework.zip"
const archiveHash = "f1dd284146c34e813a4fcd8b59c6e134298acbb776e93b901b444c13a1d74b23"
const libraryHash = "dc9464a5b00cbef0e1c0514530458ed8127126bc07bb7d37423afba7322c910b"
const headerHash = "f84b9d9ee979b21ad1a8988b67d6016d7f5031a776da2abd7b8654e361b8a45e"
const slice = "macos-arm64_x86_64"
const library = "libcodevisor_ghostty.a"
const header = "ghostty.h"

function checked(file, digest) {
  const bytes = readFileSync(file)
  if (hash("sha256", bytes) !== digest) throw new Error("Unexpected Ghostty artifact")
  return bytes
}

function prepare(repo, temp) {
  const local = join(repo, "apps/macos/Frameworks/GhosttyKit.xcframework", slice)
  const archive = join(temp, "GhosttyKit.zip")
  function input(name, member, digest) {
    const path = join(local, name)
    if (existsSync(path)) {
      const bytes = readFileSync(path)
      if (hash("sha256", bytes) === digest) return bytes
    }
    if (!existsSync(archive)) {
      execFileSync("/usr/bin/curl", [
        "--fail",
        "--silent",
        "--show-error",
        "--location",
        "--proto",
        "=https",
        "--max-filesize",
        "268435456",
        "--retry",
        "2",
        "-o",
        archive,
        release
      ])
      checked(archive, archiveHash)
    }
    return execFileSync(
      "/usr/bin/unzip",
      ["-p", archive, "GhosttyKit.xcframework/" + slice + "/" + member],
      { maxBuffer: 64 * 1024 * 1024 }
    )
  }
  const files = join(temp, "files")
  mkdirSync(files, { mode: 0o700 })
  writeFileSync(join(files, library), input("ghostty-internal.a", "libghostty.a", libraryHash))
  writeFileSync(
    join(files, header),
    input("Headers/GhosttyKit/ghostty.h", "Headers/libghostty/ghostty.h", headerHash)
  )
  checked(join(files, library), libraryHash)
  checked(join(files, header), headerHash)
  return files
}

export function ghosttyKit(repo) {
  const base = join(repo, "tmp/blood")
  const dir = join(base, "ghostty-" + libraryHash.slice(0, 16))
  if (!existsSync(dir)) {
    mkdirSync(base, { recursive: true })
    const temp = mkdtempSync(join(base, "ghostty-"))
    try {
      const files = prepare(repo, temp)
      try {
        renameSync(files, dir)
      } catch (error) {
        if (!["EEXIST", "ENOTEMPTY"].includes(error.code)) throw error
      }
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  }
  checked(join(dir, library), libraryHash)
  checked(join(dir, header), headerHash)
  return { dir, header: join(dir, header) }
}

export function ghosttyNotices() {
  return readFileSync(join(import.meta.dirname, "ghostty-notice.txt"))
}
