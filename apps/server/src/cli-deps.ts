import { execFile, type ExecFileException, spawn } from "node:child_process"
import { mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

import { bundledVersion } from "./bundled-version.js"
import { fetchJson } from "./cli/fetch-json.js"
import type { CliDeps } from "./cli/support.js"
import { resolveDataDir, resolveLogsDir } from "./infra/data-dir.js"

const runtimeDir = dirname(fileURLToPath(import.meta.url))

const execExitCode = (error: ExecFileException | null): number => {
  if (error === null) return 0
  if (typeof error.code === "number") return error.code
  return 127
}

export const makeDeps = (): CliDeps => ({
  platform: process.platform,
  exec: (command, args) =>
    new Promise((resolve) => {
      execFile(command, [...args], { encoding: "utf8" }, (error, stdout, stderr) => {
        const code = execExitCode(error)
        resolve({ code, stdout, stderr })
      })
    }),
  execInteractive: (command, args, environment) =>
    new Promise((resolve) => {
      const child = spawn(command, [...args], {
        stdio: "inherit",
        env: { ...process.env, ...environment }
      })
      child.once("error", () => resolve(127))
      child.once("exit", (code) => resolve(code ?? 1))
    }),
  spawnDetachedServer: (args, logPath) => {
    mkdirSync(dirname(logPath), { recursive: true })
    const log = openSync(logPath, "a")
    const child = spawn(process.execPath, [join(runtimeDir, "main.js"), ...args], {
      detached: true,
      windowsHide: true,
      stdio: ["ignore", log, log]
    })
    child.unref()
    return Promise.resolve(child.pid ?? -1)
  },
  fetchJson,
  readTextFile: (path) => {
    try {
      return readFileSync(path, "utf8")
    } catch {
      return undefined
    }
  },
  writeTextFile: (path, contents) => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, contents, "utf8")
  },
  removeFile: (path) => rmSync(path, { force: true }),
  processAlive: (pid) => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  },
  signal: (pid, signal) => {
    try {
      process.kill(pid, signal)
      return true
    } catch {
      return false
    }
  },
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  env: process.env,
  isRoot: process.getuid?.() === 0,
  installedVersion: () => bundledVersion(),
  dataDir: resolveDataDir(),
  logsDir: resolveLogsDir(),
  log: (line) => console.log(line),
  error: (line) => console.error(line)
})
