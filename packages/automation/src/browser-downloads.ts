import { existsSync, mkdirSync, renameSync } from "node:fs"
import { basename, dirname, join } from "node:path"

import { windowsBrowserFilename } from "./browser-windows.js"

export interface BrowserDownload {
  readonly guid: string
  readonly url: string
  readonly suggestedFilename: string
  readonly path?: string
  readonly state?: string
}

export const namedDownloadPath = (downloadsDir: string, download: BrowserDownload): string => {
  const stored = join(downloadsDir, download.guid)
  if (download.path !== undefined && download.path !== stored) return download.path

  const filename = browserFilename(download.suggestedFilename, "download")
  const named = join(downloadsDir, "named", download.guid, filename)
  if (existsSync(named)) return named
  if (!existsSync(stored)) return stored

  mkdirSync(dirname(named), { recursive: true })
  renameSync(stored, named)
  return named
}

const firstPrintableCode = 32

export const browserFilename = (suggested: string, fallback: string): string => {
  const name = basename(suggested.replaceAll("\\", "/"))
    .split("")
    .filter((unit) => unit.charCodeAt(0) >= firstPrintableCode)
    .join("")
  if (name === "" || name === "." || name === "..") return fallback
  if (process.platform === "win32") return windowsBrowserFilename(name) || fallback
  return name
}
