import { spawn } from "node:child_process"
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath, pathToFileURL } from "node:url"

import { makeDeps } from "./cli-deps.js"
import { startCommand } from "./cli/support.js"
import { resolveDataDir } from "./infra/data-dir.js"
import { recordServerRun } from "./windows-launch-log.js"
import {
  activeWindowsRelease,
  selectedBuildPath,
  windowsBuild,
  windowsNode,
  windowsReleaseDirectory
} from "./windows-release.js"

const install = fileURLToPath(new URL("../../../", import.meta.url))

const dataDirectory = (args: string[]): string => {
  const db = args.indexOf("--db")
  const file = db >= 0 && args[db + 1]
  return file ? dirname(resolve(file)) : resolve(resolveDataDir())
}

const selectRuntime = (root: string) => {
  const runtime = join(root, "runtime")
  const portable = [join(runtime, "node"), join(runtime, "bun"), join(runtime, "git", "cmd")]
  process.env.PATH = [...portable, process.env.PATH].join(";")
}

const run = async (root: string, entry: string, args: string[]): Promise<void> => {
  if (!["main", "cli", "terminal-proxy"].includes(entry))
    throw new Error("Unknown Windows server command")
  if (entry === "main" && args[0] === "serve") recordServerRun(root)
  const main = join(root, "apps", "server", "dist", entry + ".js")
  if (root === install) {
    process.argv.splice(1, process.argv.length - 1, main, ...args)
    const port = startPort(entry, args)
    if (port !== undefined) {
      process.exitCode = await startCommand(makeDeps(), { port })
      return
    }
    await import(pathToFileURL(main).href)
    return
  }
  selectRuntime(root)
  const child = spawn(windowsNode(root), [main, ...args], { stdio: "inherit", windowsHide: true })
  child.once("exit", (code) => {
    process.exitCode = code ?? 1
  })
}

const startPort = (entry: string, args: string[]): number | undefined => {
  if (entry !== "cli" || args.length !== 3 || args[0] !== "start" || args[1] !== "--port")
    return undefined
  const raw = args[2] ?? ""
  if (!/^\d{1,5}$/.test(raw)) return undefined
  const port = Number(raw)
  return port > 0 && port <= 65535 ? port : undefined
}

const waitForExit = async (pid: number) => {
  if (!Number.isSafeInteger(pid) || pid < 1) throw new Error("Missing previous server PID")
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0)
    } catch (cause) {
      if (cause instanceof Error && "code" in cause && cause.code === "ESRCH") return
      throw cause
    }
    await sleep(150)
  }
  throw new Error("The previous Windows server did not stop")
}

const replaceNumber = (file: string, value: number) => {
  const path = file + "." + process.pid
  writeFileSync(path, String(value) + "\n", { flag: "wx" })
  renameSync(path, file)
}

const restart = async (args: string[]) => {
  const [parent, dataDir, ...serve] = args
  const build = windowsBuild(install)
  if (
    !dataDir ||
    !build ||
    resolve(install) !== join(dataDir, "server-updates", windowsReleaseDirectory(build))
  )
    throw new Error("Unexpected location for the Windows server update")
  const previous = Number(parent)
  await waitForExit(previous)
  const pidFile = join(dataDir, "server.pid")
  if (existsSync(pidFile) && Number(readFileSync(pidFile, "utf8").trim()) === previous)
    replaceNumber(pidFile, process.pid)
  replaceNumber(selectedBuildPath(dataDir), build)
  selectRuntime(install)
  await run(install, "main", ["serve", ...serve])
}

const [action = "", ...args] = process.argv.slice(2)
if (action === "restart") await restart(args)
else await run(activeWindowsRelease(install, dataDirectory(args)), action, args)
