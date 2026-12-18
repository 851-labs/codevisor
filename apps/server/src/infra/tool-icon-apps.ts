import { execFile } from "node:child_process"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { extname, isAbsolute, join } from "node:path"
import { promisify } from "node:util"

import { windowsDesktopHelper, windowsDesktopStatus } from "@codevisor/automation"

export type RunCommand = (file: string, args: ReadonlyArray<string>) => Promise<string>

export type AppIconLoader = (
  bundleId: string,
  path: string | undefined
) => Promise<Uint8Array | undefined>

const BUNDLE_ID = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/

const ICON_PIXELS = "128"

export const systemAppIcons = (): { readonly appIcon?: AppIconLoader } => {
  if (process.platform === "darwin") return { appIcon: makeAppIconLoader() }
  if (process.platform === "win32") return { appIcon: windowsAppIcon }
  return {}
}

const windowsAppIcon: AppIconLoader = async (id, path = id) => {
  if (id !== path || !/^[a-z]:[\\/].+\.exe$/i.test(path) || !windowsDesktopStatus().available)
    return undefined
  try {
    const { stdout } = await promisify(execFile)(windowsDesktopHelper, ["icon", path], {
      encoding: "buffer",
      windowsHide: true,
      timeout: 5000
    })
    return stdout
  } catch {
    return undefined
  }
}

export const makeAppIconLoader = (
  deps: {
    readonly run?: RunCommand
    readonly readFile?: (path: string) => Promise<Uint8Array>
  } = {}
): AppIconLoader => {
  /* v8 ignore start */
  const run =
    deps.run ??
    (async (file: string, args: ReadonlyArray<string>) =>
      (await promisify(execFile)(file, [...args], { timeout: 5_000 })).stdout)
  const read = deps.readFile ?? (async (path: string) => new Uint8Array(await readFile(path)))
  /* v8 ignore stop */

  const plistValue = async (app: string, key: string): Promise<string | undefined> => {
    const plist = join(app, "Contents", "Info.plist")
    const value = await run("/usr/bin/plutil", ["-extract", key, "raw", "-o", "-", plist]).catch(
      () => ""
    )
    return value.trim() === "" ? undefined : value.trim()
  }

  const iconOf = async (app: string, bundleId: string): Promise<Uint8Array | undefined> => {
    if ((await plistValue(app, "CFBundleIdentifier")) !== bundleId) return undefined
    const name = await plistValue(app, "CFBundleIconFile")
    if (name === undefined) return undefined
    const icns = join(app, "Contents", "Resources", extname(name) === "" ? `${name}.icns` : name)
    const dir = await mkdtemp(join(tmpdir(), "codevisor-app-icon-"))
    const png = join(dir, "icon.png")
    try {
      await run("/usr/bin/sips", ["-s", "format", "png", "-Z", ICON_PIXELS, icns, "--out", png])
      return await read(png)
    } catch {
      return undefined
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }

  return async (bundleId, path) => {
    if (!BUNDLE_ID.test(bundleId)) return undefined
    if (path !== undefined && isAbsolute(path) && path.endsWith(".app")) {
      const icon = await iconOf(path, bundleId)
      if (icon !== undefined) return icon
    }
    const found = await run("/usr/bin/mdfind", [
      `kMDItemCFBundleIdentifier == "${bundleId}"`
    ]).catch(() => "")
    for (const app of found.split("\n").map((line) => line.trim())) {
      if (!app.endsWith(".app") || app === path) continue
      const icon = await iconOf(app, bundleId)
      if (icon !== undefined) return icon
    }
    return undefined
  }
}
