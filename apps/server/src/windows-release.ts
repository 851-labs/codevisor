import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

import type { ServerRelease } from "@codevisor/updater"

export const windowsTarget = "windows-x64"

export const windowsReleaseDirectory = (build: number | undefined): string => {
  if (build === undefined || !Number.isSafeInteger(build) || build < 1)
    throw new Error("Missing or invalid Windows server build number")
  return `windows-${build}`
}

export const windowsRelease = (release: ServerRelease): boolean => {
  const { archiveURL, checksumURL, buildNumber } = release
  if (buildNumber === undefined || !Number.isSafeInteger(buildNumber) || buildNumber < 1)
    return false
  if (checksumURL !== archiveURL + ".sha256") return false
  if (!URL.canParse(archiveURL)) return false
  const url = new URL(archiveURL)
  return (
    url.origin === "https://updates.codevisor.dev" &&
    url.pathname.endsWith("/codevisor-server-windows-x64.tar.gz")
  )
}

export const windowsBuild = (root: string): number | undefined => {
  try {
    const file = join(root, "apps", "server", "dist", "BUILD.json")
    const data: unknown = JSON.parse(readFileSync(file, "utf8"))
    if (data === null || typeof data !== "object" || !("buildNumber" in data)) return undefined
    if (!("target" in data) || data.target !== windowsTarget) return undefined
    if (typeof data.buildNumber === "number" && Number.isSafeInteger(data.buildNumber))
      return data.buildNumber
  } catch {}
  return undefined
}

export const windowsNode = (root: string): string => join(root, "runtime", "node", "node.exe")
export const selectedBuildPath = (dataDir: string): string => join(dataDir, "windows-build")

export const activeWindowsRelease = (install: string, dataDir: string): string => {
  const installedBuild = windowsBuild(install)
  if (installedBuild === undefined) return install
  const selection = selectedBuildPath(dataDir)
  if (!existsSync(selection)) return install
  const selected = Number(readFileSync(selection, "utf8").trim())
  if (!Number.isSafeInteger(selected) || selected <= installedBuild) return install
  const root = join(dataDir, "server-updates", windowsReleaseDirectory(selected))
  if (windowsBuild(root) !== selected || !existsSync(windowsNode(root))) return install
  return root
}
