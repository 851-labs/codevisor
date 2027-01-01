import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync
} from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { stagePageTool } from "../release/pages.mjs"

const repo = fileURLToPath(new URL("../../../", import.meta.url))

export function stageWindowsBlood(root, bin, development = false) {
  const dist = join(root, "apps/server/dist")
  const manifest = join(dist, "BUILD.json")
  const { target, buildNumber, version } = JSON.parse(readFileSync(manifest, "utf8"))
  if (
    existsSync(join(root, "apps/server/src")) ||
    target !== "windows-x64" ||
    !Number.isSafeInteger(buildNumber) ||
    buildNumber < 1 ||
    !existsSync(join(root, "runtime/node/node.exe")) ||
    !existsSync(join(dist, "windows-launcher.js"))
  ) {
    throw new Error("Expected a staged Windows server release")
  }
  const video = join(root, "node_modules/ffmpeg-static/ffmpeg.exe")
  if (!existsSync(video)) throw new Error("Missing staged ffmpeg.exe")
  const suffix = development ? "-dev.exe" : ".exe"
  const programs = [
    ["vcruntime140.dll", "bin/vcruntime140.dll"],
    ["vcruntime140.dll", "libexec/vcruntime140.dll"],
    ["codevisor-server" + suffix, "bin/codevisor-server.exe"],
    ["codevisor-server" + suffix + ".frames", "bin/codevisor-server.exe.frames"],
    ["codevisor-runner" + suffix, "libexec/codevisor-runner.exe"],
    ...[
      "codevisor-sandbox.exe",
      "codevisor-processes.exe",
      "codevisor-desktop.exe",
      "codevisor-browser-host.exe"
    ].map((name) => [name, join("bin", name)])
  ]
  for (const [source] of programs) {
    if (!existsSync(join(bin, source))) throw new Error("Missing " + source)
  }
  for (const folder of ["bin", "libexec"]) mkdirSync(join(root, folder), { recursive: true })
  for (const [source, file] of programs) copyFileSync(join(bin, source), join(root, file))
  stagePageTool(repo, join(repo, "apps/server-blood"), root)
  renameSync(video, join(root, "bin/ffmpeg.exe"))
  cpSync(join(repo, "packages/terminal/resources"), join(root, "terminal"), { recursive: true })
  copyFileSync(manifest, join(root, "BUILD.json"))
  if (typeof version === "string" && version) writeFileSync(join(root, "VERSION"), version + "\n")
  for (const name of ["main.js", "cli.js"])
    copyFileSync(new URL("entry.mjs", import.meta.url), join(dist, name))
}
