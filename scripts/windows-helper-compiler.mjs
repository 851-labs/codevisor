import { execFileSync } from "node:child_process"
import { mkdirSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("..", import.meta.url))
const framework = join(
  process.env.SystemRoot ?? "C:\\Windows",
  "Microsoft.NET",
  "Framework64",
  "v4.0.30319"
)

export function compile(packageName, directory, executable, references, destination) {
  const source = join(root, "packages", packageName, "windows", directory)
  const output = destination ?? join(root, "packages", packageName, "dist")
  mkdirSync(output, { recursive: true })
  const files = readdirSync(source)
    .filter((name) => name.endsWith(".cs"))
    .map((name) => join(source, name))
  execFileSync(
    join(framework, "csc.exe"),
    [
      "/nologo",
      "/target:exe",
      "/optimize+",
      "/platform:x64",
      "/warnaserror+",
      `/out:${join(output, executable)}`,
      ...references.map((name) => `/reference:${join(framework, name)}.dll`),
      join(root, "scripts", "WindowsArguments.cs"),
      ...files
    ],
    { stdio: "inherit" }
  )
}

if (process.platform !== "win32" || process.arch !== "x64") {
  throw new Error("Build the Windows helpers on 64-bit Windows with the .NET Framework installed.")
}

export function buildDesktop(destination) {
  compile(
    "automation",
    "desktop",
    "codevisor-desktop.exe",
    [
      "System.Drawing",
      "System.Windows.Forms",
      "System.Web.Extensions",
      "WPF/WindowsBase",
      "WPF/UIAutomationClient",
      "WPF/UIAutomationTypes"
    ],
    destination
  )
}

export function buildBrowserHost(destination) {
  compile(
    "automation",
    "host",
    "codevisor-browser-host.exe",
    ["System.Web.Extensions"],
    destination
  )
}
