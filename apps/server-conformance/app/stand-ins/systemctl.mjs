import { spawn } from "node:child_process"
import { existsSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { note, root, words } from "./linux-machine.mjs"

const unit = join(process.env.HOME, ".config/systemd/user/codevisor-desktop.service")
const mainPid = join(root, "unit.pid")
const verb = words[1]

const stop = () => {
  if (!existsSync(mainPid)) return
  try {
    process.kill(Number(readFileSync(mainPid, "utf8")), "SIGTERM")
  } catch {
    process.exitCode = 0
  }
  rmSync(mainPid)
}

const start = () => {
  const command = /^ExecStart=(.*)$/m.exec(readFileSync(unit, "utf8"))[1]
  const [program, ...rest] = [...command.matchAll(/"([^"]*)"/g)].map((found) => found[1])
  const log = openSync(join(root, "unit.log"), "a")
  const child = spawn(program, rest, { detached: true, stdio: ["ignore", log, log] })
  child.unref()
  writeFileSync(mainPid, String(child.pid))
}

note("systemctl", words)
if (process.env.STAND_IN_SYSTEMD !== "1") process.exitCode = 1
else if (verb === "restart") {
  stop()
  start()
} else if (verb === "disable") stop()
