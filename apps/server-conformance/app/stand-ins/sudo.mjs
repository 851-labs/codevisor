import { existsSync, readdirSync, renameSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as pause } from "node:timers/promises"

import { note, root, words } from "./linux-machine.mjs"

const shelf = join(root, "shelf")
const command = words.slice(words.indexOf("1200") + 1)

if (process.env.STAND_IN_SUDO !== "passwordless") process.exitCode = 1
else if (words[1] !== "true") {
  note("sudo", command)
  await pause(Number(process.env.STAND_IN_SUDO_MS ?? 0))
  if (process.env.STAND_IN_INSTALL === "fails") {
    console.log("E: Unable to locate package xfce4")
    process.exitCode = 100
  } else if (command.includes("install") && existsSync(shelf))
    for (const name of readdirSync(shelf))
      renameSync(join(shelf, name), join(process.env.HOME, ".local/bin", name))
}
