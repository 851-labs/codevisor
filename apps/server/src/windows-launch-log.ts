import { appendFileSync, mkdirSync } from "node:fs"
import { join } from "node:path"

import { resolveLogsDir } from "./infra/data-dir.js"
import { windowsBuild } from "./windows-release.js"

export const recordServerRun = (root: string): void => {
  const build = windowsBuild(root)
  if (build === undefined) return
  const logs = resolveLogsDir()
  const began = performance.now()
  const write = (event: "server-launch" | "server-exit", exitCode?: number) => {
    const elapsedMs = Math.round(performance.now() - began)
    const line = JSON.stringify({ event, build, elapsedMs, exitCode })
    try {
      mkdirSync(logs, { recursive: true })
      appendFileSync(join(logs, "server.log"), line + "\n")
    } catch {}
  }
  write("server-launch")
  process.once("exit", (code) => write("server-exit", code >>> 0))
}
