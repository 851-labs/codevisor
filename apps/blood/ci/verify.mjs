import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { lstatSync, mkdirSync, readFileSync, readdirSync } from "node:fs"
import { join, resolve } from "node:path"

import { checkMachO, releasePlist } from "./stage.mjs"

const product = "Codevisor Blood"
const contents = product + ".app/Contents"
const binary = contents + "/MacOS/" + product
const expected = [
  product + ".app/",
  contents + "/",
  contents + "/Info.plist",
  contents + "/MacOS/",
  binary,
  contents + "/Resources/",
  ...[
    "LICENSE",
    "Preview.icns",
    "Blood-LICENSE.txt",
    "ThirdPartyNotices.txt",
    "THIRD-PARTY-NOTICES.md",
    "UNICODE-LICENSE.txt"
  ].map((file) => contents + "/Resources/" + file)
]

export function inspectManifest(entries) {
  const files = new Set(expected)
  for (const item of entries) {
    if (!files.delete(item)) throw new Error("Unexpected or duplicate handoff entry")
  }
  if (files.size) throw new Error("Incomplete Blood application")
}

export function verifyDigest(path, digest) {
  const file = lstatSync(path)
  if (!file.isFile() || !file.size || file.size > 80 * 1024 * 1024)
    throw new Error("Expected a regular preview archive")
  const actual = createHash("sha256").update(readFileSync(path)).digest("hex")
  if (digest !== actual) throw new Error("Preview archive digest mismatch")
}

function walk(parent, name, entries) {
  const info = lstatSync(join(parent, name))
  if (info.isSymbolicLink()) throw new Error("Unexpected file in the preview")
  if (info.mode & 0o7022) throw new Error("Unsafe permissions in the preview")
  if (info.isDirectory()) {
    entries.push(name + "/")
    for (const child of readdirSync(join(parent, name))) walk(parent, name + "/" + child, entries)
  } else {
    const executable = Boolean(info.mode & 0o100)
    if (name !== binary && info.mode & 0o011) throw new Error("Unexpected executable")
    if (!info.isFile() || info.nlink !== 1 || !info.size || executable !== (name === binary))
      throw new Error("Unexpected file in the preview")
    entries.push(name)
  }
}

export function verifyBundle(folder, env) {
  const entries = []
  for (const name of readdirSync(folder)) walk(folder, name, entries)
  inspectManifest(entries)
  const plist = readFileSync(join(folder, contents, "Info.plist"), "utf8")
  if (plist !== releasePlist({ ...env, GITHUB_RUN_ATTEMPT: env.BLOOD_BUILD_ATTEMPT }))
    throw new Error("Unexpected preview metadata")
  const preview = readFileSync(join(folder, contents, "Resources/Preview.icns"))
  if (!preview.equals(readFileSync(new URL("../brand/Preview.icns", import.meta.url))))
    throw new Error("Unexpected Blood icon")
  checkMachO(readFileSync(join(folder, binary)))
}

export function unpackMac(path, dest, env) {
  verifyDigest(path, env.BLOOD_BUILD_SHA256)
  const list = (flag) => execFileSync("/usr/bin/unzip", [flag, path], { encoding: "utf8" })
  inspectManifest(list("-Z1").trimEnd().split("\n"))
  const modes = list("-Zl").trimEnd().split("\n").slice(2, -1)
  if (modes.length !== expected.length || modes.some((mode) => !/^[-d][rwx-]{9} /.test(mode)))
    throw new Error("Unexpected archive member type")

  mkdirSync(dest)
  execFileSync("/usr/bin/ditto", ["--norsrc", "-x", "-k", path, dest])
  verifyBundle(dest, env)
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  unpackMac(resolve("dist/unsigned-macOS-arm64.zip"), resolve("dist/sign"), process.env)
}
