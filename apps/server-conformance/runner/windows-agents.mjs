import { execFileSync } from "node:child_process"
import { writeFileSync, copyFileSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

let compiled
const executable = () => {
  if (compiled) return compiled
  const root = mkdtempSync(join(tmpdir(), "agent-exe-"))
  process.once("exit", () => rmSync(root, { recursive: true, force: true }))
  const program = join(root, "agent.exe")
  execFileSync(join(process.env.SystemRoot, "Microsoft.NET/Framework64/v4.0.30319/csc.exe"), [
    "/nologo",
    "/platform:x64",
    "/out:" + program,
    resolve(import.meta.dirname, "../../../scripts/WindowsArguments.cs"),
    join(import.meta.dirname, "FakeAgent.cs")
  ])
  compiled = program
  return program
}

export function windowsAgents(bin, names, fake, home, folder) {
  for (const name of names) {
    if (name === "codex") {
      copyFileSync(process.execPath, join(bin, "codex.exe"))
      writeFileSync(
        join(folder, "app-server"),
        `process.argv.splice(2, 0, "app-server")\nimport(${JSON.stringify(pathToFileURL(fake).href)})`
      )
    } else copyFileSync(executable(), join(bin, name + ".exe"))
  }
  return {
    PATH: bin,
    USERPROFILE: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    TEMP: home,
    TMP: home,
    SystemRoot: process.env.SystemRoot,
    FAKE_AGENT_FOLDER: folder,
    FAKE_AGENT_PROGRAM: fake,
    FAKE_AGENT_NODE: process.execPath
  }
}

export function windowsVersion(path, text, status = 0, log = true) {
  copyFileSync(executable(), path + ".exe")
  writeFileSync(path + ".version", [text, status, log ? "log" : "quiet"].join("\n"))
}
