import { spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync } from "node:fs"
import { mkdir, open, unlink } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"

import { tarExecutable, windowsPowerShell } from "@codevisor/processes/commands"

import { resolveLogsDir } from "./infra/data-dir.js"
import {
  selectedBuildPath,
  windowsBuild,
  windowsNode,
  windowsReleaseDirectory
} from "./windows-release.js"

const runInstaller = async (program: string, args: string[]) => {
  const child = spawn(program, args, {
    stdio: ["ignore", "inherit", "inherit"],
    windowsHide: true
  })
  const [code] = await once(child, "exit")
  if (code !== 0) throw new Error("The Windows installer failed. Check the server log.")
}

const launcher = (root: string) => join(root, "apps", "server", "dist", "windows-launcher.js")

export const installWindowsUpdate = async (
  root: string,
  archive: string,
  expectedBuild: number | undefined
): Promise<string> => {
  await runInstaller(tarExecutable, ["-xzf", archive, "-C", root])
  await unlink(archive)
  if (!expectedBuild || windowsBuild(root) !== expectedBuild)
    throw new Error("The Windows server archive doesn't match the published build")
  await runInstaller(windowsPowerShell(process.env), [
    "-NoLogo",
    "-NonInteractive",
    "-NoProfile",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    join(root, "scripts", "setup-windows.ps1")
  ])
  if (!existsSync(launcher(root)) || !existsSync(windowsNode(root)))
    throw new Error("The downloaded Windows server is incomplete")
  return root
}

export const startWindowsUpdate = async (
  root: string,
  dataDir: string,
  args: ReadonlyArray<string>
): Promise<void> => {
  const logs = resolveLogsDir()
  await mkdir(logs, { recursive: true })
  const log = await open(join(logs, "server.log"), "a")
  try {
    const child = spawn(
      windowsNode(root),
      [launcher(root), "restart", String(process.pid), dataDir, ...args],
      { detached: true, stdio: ["ignore", log.fd, log.fd], windowsHide: true }
    )
    await once(child, "spawn")
    child.unref()
  } finally {
    await log.close()
  }
}

export const windowsGuard = (
  staged: string,
  dataDir: string,
  entry: string | undefined,
  build: number | undefined
) => {
  const guard = join(staged, "libexec", "codevisor-update.exe")
  if (!existsSync(guard)) return undefined
  if (!entry || !build) throw new Error("Missing the running Windows server build")
  const installRoot = resolve(dirname(entry), "../../..")
  if (windowsBuild(installRoot) !== build || !existsSync(launcher(installRoot)))
    throw new Error("Cannot locate the current Windows server for rollback")
  const versions = join(dataDir, "server-updates")
  const selected = join(versions, windowsReleaseDirectory(build))
  const installed = installRoot === selected ? versions : installRoot
  const pointer = {
    path: selectedBuildPath(dataDir),
    versions,
    installed,
    staged,
    launcher: launcher(installRoot)
  }
  return { kind: "guarded" as const, guard, installRoot, pointer }
}
