import { execFileSync } from "node:child_process"
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs"
import { basename, dirname, join } from "node:path"

import { giveBuildIdOf } from "./build-id.mjs"
import { infoPlist } from "./identity.mjs"

const repo = join(import.meta.dirname, "../../..")
const macApp = join(repo, "apps/macos/Codevisor")

export function clientLibraries(program) {
  if (program === undefined) return []
  return ["libCodevisorMacHost.dylib", "libscreen_channel.dylib"].map((name) => {
    const file = join(dirname(program), name)
    if (!statSync(file, { throwIfNoEntry: false })?.isFile())
      throw new Error(`Missing client library: ${file}`)
    return file
  })
}

export function bundleApp({ folder, program, updater, icons, server, libraries = [], ...about }) {
  if (!existsSync(join(server, "darwin-arm64/main.js"))) {
    throw new Error(`There is no server for this Mac in ${server}`)
  }
  const contents = join(folder, "Contents")
  const resources = join(contents, "Resources")
  rmSync(folder, { recursive: true, force: true })
  addProgram(program, join(contents, "MacOS/Codevisor"))
  for (const library of libraries) {
    const name = basename(library)
    if (!name.endsWith(".dylib")) throw new Error(`Expected a dynamic library: ${name}`)
    copyFileSync(library, join(contents, "MacOS", name))
  }
  addProgram(updater, join(contents, "Helpers/codevisor-update"))
  addProgram(
    join(macApp, "Resources/codevisor-server-agent"),
    join(resources, "codevisor-server-agent")
  )
  const agents = join(contents, "Library/LaunchAgents")
  cpSync(join(macApp, "LaunchAgents"), agents, { recursive: true })
  for (const name of ["AppIcon.icns", "Assets.car"])
    copyFileSync(join(icons, name), join(resources, name))
  execFileSync("cp", ["-cRp", server, join(resources, "server")])
  shareLocalNetworkPermission(program, join(resources, "server/darwin-arm64/bin/codevisor-server"))
  writeFileSync(join(contents, "PkgInfo"), "APPL????")
  writePlist(join(contents, "Info.plist"), infoPlist(about))
}

function shareLocalNetworkPermission(program, server) {
  if (existsSync(server)) giveBuildIdOf(program, server)
}

function addProgram(from, to) {
  mkdirSync(dirname(to), { recursive: true })
  copyFileSync(from, to)
  chmodSync(to, 0o755)
}

function writePlist(path, value) {
  writeFileSync(path, JSON.stringify(value))
  execFileSync("plutil", ["-convert", "xml1", path])
}
