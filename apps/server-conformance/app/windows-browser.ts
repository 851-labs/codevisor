import { execFileSync } from "node:child_process"
import { mkdirSync } from "node:fs"
import { dirname, join } from "node:path"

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
    SystemRoot: process.env["SystemRoot"],
    ProgramFiles: process.env["ProgramFiles"],
    "ProgramFiles(x86)": process.env["ProgramFiles(x86)"],
    TEMP: profile,
    TMP: profile,
    PATH: process.env["PATH"],
    CODEVISOR_CLOUD_URL: "http://127.0.0.1:1",
    HOME: profile,
    USERPROFILE: profile,
    LOCALAPPDATA: local,
    APPDATA: roaming
  }
}

export const installWindowsChrome = (home: string) => {
  const program = join(home, "Google/Chrome/Application/chrome.exe")
  mkdirSync(dirname(program), { recursive: true })
  execFileSync(join(process.env["SystemRoot"]!, "Microsoft.NET/Framework64/v4.0.30319/csc.exe"), [
    "/nologo",
    "/out:" + program,
    join(import.meta.dirname, "FakeChrome.cs")
  ])
}
