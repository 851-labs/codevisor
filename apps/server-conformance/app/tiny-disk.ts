import { execFileSync, spawnSync } from "node:child_process"
import { join } from "node:path"

import { onTestFinished } from "vitest"

import { temporaryHome } from "./stand-in-server.js"

const size = "4m"

export const canMountTinyDisk = (): boolean =>
  process.platform === "darwin" ||
  (process.platform === "linux" && spawnSync("sudo", ["-n", "true"]).status === 0)

export const mountTinyDisk = (folder: string): void => {
  if (process.platform === "darwin") return mountImage(folder)

  const options = `size=${size},uid=${process.getuid?.() ?? 0},mode=0700`
  execFileSync("sudo", ["-n", "mount", "-t", "tmpfs", "-o", options, "tmpfs", folder])
  onTestFinished(() => void spawnSync("sudo", ["-n", "umount", "-l", folder]))
}

const mountImage = (folder: string): void => {
  const image = join(temporaryHome(), "tiny.dmg")
  execFileSync("hdiutil", ["create", "-quiet", "-size", size, "-fs", "HFS+", image])
  execFileSync("hdiutil", ["attach", "-quiet", "-nobrowse", "-mountpoint", folder, image])
  onTestFinished(() => void spawnSync("hdiutil", ["detach", "-quiet", "-force", folder]))
}
