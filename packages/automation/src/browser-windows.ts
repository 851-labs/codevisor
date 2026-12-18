import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { join } from "node:path"

const browsers = [
  { directory: "Google/Chrome", executable: "chrome.exe" },
  { directory: "Chromium", executable: "chrome.exe" },
  { directory: "Microsoft/Edge", executable: "msedge.exe" },
  { directory: "BraveSoftware/Brave-Browser", executable: "brave.exe" }
]

const reservedDevice = /^(?:con|prn|aux|nul|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i

export const windowsBrowserFilename = (name: string): string => {
  const file = name.replace(/[<>:"|?*]/g, "_").replace(/[ .]+$/, "")
  return reservedDevice.test(file) ? "_" + file : file
}

export const windowsBrowserProfiles = (home: string, local = join(home, "AppData", "Local")) =>
  browsers.map(({ directory }) => join(local, directory, "User Data"))

export const windowsBrowserPaths = (env: NodeJS.ProcessEnv): string[] => {
  const roots = [env.LOCALAPPDATA, env.ProgramW6432, env.ProgramFiles, env["ProgramFiles(x86)"]]
  const systemProfile = /[\\/]system32[\\/]config[\\/]systemprofile[\\/]?$/i.test(
    env.USERPROFILE ?? ""
  )
  return browsers.flatMap(({ directory, executable }) => {
    if (systemProfile && executable === "msedge.exe") return []
    return roots.flatMap((root) => (root ? [join(root, directory, "Application", executable)] : []))
  })
}

export const installedWindowsBrowser = (): string | undefined =>
  windowsBrowserPaths(process.env).find(existsSync)

export const windowsBrowserRunning = (): boolean => {
  const list = spawnSync("tasklist.exe", ["/fo", "csv", "/nh"], {
    encoding: "utf8",
    timeout: 3000,
    windowsHide: true
  })
  if (list.status !== 0) return false
  const names = new Set(list.stdout.split(/\r?\n/).map((line) => line.split('"')[1]?.toLowerCase()))
  return browsers.some(({ executable }) => names.has(executable))
}

export const windowsBrowserPage = (chrome: string | undefined, page: string) => {
  const command = chrome ?? installedWindowsBrowser()
  if (!command) throw new Error("Install Chrome, Chromium, Edge, or Brave to use the extension.")
  if (page === "chrome://extensions/" && /msedge\.exe$/i.test(command)) page = "edge://extensions/"
  return { command, page }
}
