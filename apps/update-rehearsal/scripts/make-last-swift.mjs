import { execFileSync } from "node:child_process"
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { join } from "node:path"

import { checkApp, signApp } from "../../../scripts/release/blood-app/sign.mjs"

const [published, built, updater, folder, build, publicKey] = process.argv.slice(2)
if (publicKey === undefined) {
  throw new Error(
    "usage: make-last-swift.mjs <published app> <built app> <codevisor-update> <signed folder> <build> <public test key>"
  )
}
if (folder.endsWith(".app"))
  throw new Error("macOS would list it as a second Codevisor: leave out .app")

const contents = join(folder, "Contents")
rmSync(folder, { recursive: true, force: true })
clone(published, folder)
rmSync(join(contents, "CodeResources"), { force: true })
takeNewCode()
addHelper()
stamp("CFBundleVersion", build)
stamp("CFBundleShortVersionString", "0.9.0")
stamp("SUPublicEDKey", publicKey)
stampServer()
signApp(folder)
checkApp(folder)

function takeNewCode() {
  for (const part of ["MacOS", "Info.plist", "PkgInfo"]) replace(part)
  const kept = new Set(["server", "codevisor-server-agent"])
  for (const name of readdirSync(join(built, "Contents/Resources"))) {
    if (!kept.has(name)) replace(join("Resources", name))
  }
}

function replace(part) {
  rmSync(join(contents, part), { recursive: true, force: true })
  cpSync(join(built, "Contents", part), join(contents, part), {
    recursive: true,
    verbatimSymlinks: true
  })
}

function addHelper() {
  mkdirSync(join(contents, "Helpers"), { recursive: true })
  copyFileSync(updater, join(contents, "Helpers/codevisor-update"))
}

function stamp(key, value) {
  execFileSync("plutil", ["-replace", key, "-string", value, join(contents, "Info.plist")])
}

function stampServer() {
  const manifest = join(contents, "Resources/server/darwin-arm64/BUILD.json")
  const about = JSON.parse(readFileSync(manifest, "utf8"))
  writeFileSync(manifest, JSON.stringify({ ...about, buildNumber: Number(build) }))
}

function clone(from, to) {
  execFileSync("cp", ["-cRp", from, to])
}
