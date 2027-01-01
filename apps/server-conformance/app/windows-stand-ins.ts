import { execFileSync } from "node:child_process"
import { copyFileSync, existsSync, writeFileSync } from "node:fs"
import { delimiter, join } from "node:path"
import { fileURLToPath } from "node:url"

const source = (file: string) => fileURLToPath(new URL(file, import.meta.url))

export const windowsEnvironment = (home: string, bin: string): Record<string, string> => {
  const system = process.env["SystemRoot"] ?? ""
  const git = process.env["PATH"]
    ?.split(delimiter)
    .find((folder) => folder && existsSync(join(folder, "git.exe")))
  const search = [bin, join(system, "System32")]
  if (git) search.push(git)
  return {
    HOME: home,
    USERPROFILE: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    TEMP: home,
    TMP: home,
    SystemRoot: system,
    ComSpec: join(system, "System32", "cmd.exe"),
    PATH: search.join(delimiter)
  }
}

export const windowsStandIn = (
  bin: string,
  name: string,
  script: URL,
  env: Record<string, string> = {}
): void => {
  const launcher = join(bin, "stand-in.exe")
  if (!existsSync(launcher)) {
    execFileSync(
      join(process.env["SystemRoot"] ?? "", "Microsoft.NET/Framework64/v4.0.30319/csc.exe"),
      [
        "/nologo",
        "/platform:x64",
        "/out:" + launcher,
        source("../../../scripts/WindowsArguments.cs"),
        source("../runner/FakeAgent.cs")
      ]
    )
    writeFileSync(join(bin, "node.txt"), process.execPath)
  }
  copyFileSync(launcher, join(bin, name + ".exe"))
  const setup = "Object.assign(process.env," + JSON.stringify(env) + ")"
  writeFileSync(
    join(bin, name + ".mjs"),
    setup + "\nawait import(" + JSON.stringify(script.href) + ")\n"
  )
}

export const windowsServerEnvironment = (home: string) => ({
  PATH: process.env["PATH"],
  SystemRoot: process.env["SystemRoot"],
  USERPROFILE: home,
  LOCALAPPDATA: home,
  CODEVISOR_NATIVE_MESSAGING_DIRS: join(home, "Hosts"),
  APPDATA: home,
  TEMP: join(home, "tmp"),
  TMP: join(home, "tmp")
})
