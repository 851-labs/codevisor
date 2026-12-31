import { mkdirSync, readdirSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

const folderName = "cv-swift"
const leftBySwift = "TemporaryDirectory."
const dayMilliseconds = 24 * 60 * 60 * 1000

const swiftCommands = new Set(["swift", "swiftc", "xcodebuild"])

export function runsSwift(command: string, args: ReadonlyArray<string>): boolean {
  const name = basename(command)
  return swiftCommands.has(name) || (name === "xcrun" && swiftCommands.has(args[0] ?? ""))
}

export function swiftTemporaryFolder(parent: string = tmpdir()): string {
  if (basename(parent) === folderName) return parent

  const folder = join(parent, folderName)
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const dayAgo = Date.now() - dayMilliseconds
  for (const name of readdirSync(folder)) {
    const path = join(folder, name)
    if (name.startsWith(leftBySwift) && lastChange(path) < dayAgo)
      rmSync(path, { recursive: true, force: true })
  }
  return folder
}

function lastChange(path: string): number {
  return statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? Infinity
}
