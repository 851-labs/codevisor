import { execFile, spawn } from "node:child_process"
import { mkdir, stat } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"

import { delay, waitForExit } from "../../packages/devtools/src/child-processes.ts"

const execute = promisify(execFile)
const wallpaperMilliseconds = 700
const treeBytes = 64 * 1024 * 1024

const modified = (file) =>
  stat(file).then(
    ({ mtimeMs }) => mtimeMs,
    () => 0
  )

const compiled = async (root) => {
  const source = join(root, "scripts/reference/stage.swift")
  const folder = join(root, "tmp/reference")
  const binary = join(folder, "stage")
  if ((await modified(binary)) > (await modified(source))) return binary

  await mkdir(folder, { recursive: true })
  await execute("swiftc", ["-O", source, "-o", binary])
  return binary
}

export const openStage = async (root, desktop = "gray") => {
  const binary = await compiled(root)
  const wallpaper = spawn(binary, ["wallpaper", desktop], { stdio: "ignore" })
  await delay(wallpaperMilliseconds)
  const call = async (pid, ...words) => {
    const { stdout } = await execute(binary, [String(pid), ...words], { maxBuffer: treeBytes })
    return stdout
  }
  return {
    run: (pid, step) => call(pid, ...step),
    tree: (pid) => call(pid, "tree"),
    picture: (pid, file, scale, window) =>
      call(pid, "shot", file, scale, ...(window ? [window] : [])),
    close: async () => {
      wallpaper.kill("SIGTERM")
      await waitForExit(wallpaper)
    }
  }
}
