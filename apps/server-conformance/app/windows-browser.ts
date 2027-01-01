import { mkdirSync } from "node:fs"
import { join } from "node:path"

export const windowsBrowsers = (): string[] =>
  [process.env["ProgramFiles"], process.env["ProgramFiles(x86)"], process.env["LOCALAPPDATA"]]
    .filter((path): path is string => Boolean(path))
    .flatMap((path) => [
      join(path, "Google/Chrome/Application/chrome.exe"),
      join(path, "Microsoft/Edge/Application/msedge.exe")
    ])

export const windowsProfile = (profile: string): NodeJS.ProcessEnv => {
  const local = join(profile, "AppData", "Local")
  const roaming = join(profile, "AppData", "Roaming")
  mkdirSync(local, { recursive: true })
  mkdirSync(roaming, { recursive: true })
  return {
    ...process.env,
    HOME: profile,
    USERPROFILE: profile,
    LOCALAPPDATA: local,
    APPDATA: roaming
  }
}
