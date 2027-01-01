import { execFileSync } from "node:child_process"
import { copyFileSync, existsSync, writeFileSync } from "node:fs"
import { delimiter, join } from "node:path"
import { fileURLToPath } from "node:url"

export const windowsEnvironment = (home: string, bin: string): Record<string, string> => {
  const system = process.env["SystemRoot"] ?? ""
  return {
    HOME: home,
    USERPROFILE: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    TEMP: home,
    TMP: home,
    SystemRoot: system,
    ComSpec: join(system, "System32", "cmd.exe"),
    PATH: [bin, join(system, "System32")].join(delimiter)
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
    const source = (file: string) => fileURLToPath(new URL(file, import.meta.url))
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
