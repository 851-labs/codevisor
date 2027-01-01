import { execFileSync, spawnSync } from "node:child_process"
import { closeSync, openSync, readdirSync, readSync } from "node:fs"
import { basename, join } from "node:path"

import { DESIGNATED_REQUIREMENT, IDENTITY } from "./identity.mjs"

const release = join(import.meta.dirname, "..")
const MACH_O = new Set(["cffaedfe", "cafebabe"])

export function signApp(folder, { identity = ourCertificate() } = {}) {
  const sign = (path, ...more) =>
    execFileSync(
      join(release, "codesign-with-timestamp-retry.sh"),
      ["--force", "--options", "runtime", "--timestamp", "--sign", identity, ...more, path],
      { stdio: "inherit", timeout: 120_000 }
    )
  for (const program of unsignedPrograms(join(folder, "Contents/Resources/server"))) {
    const isNode = basename(program) === "node"
    sign(program, ...(isNode ? ["--entitlements", join(release, "node-entitlements.plist")] : []))
  }
  sign(
    join(folder, "Contents/Helpers/codevisor-update"),
    "--identifier",
    `${IDENTITY.bundleIdentifier}.update`
  )
  const macOS = join(folder, "Contents/MacOS")
  for (const entry of readdirSync(macOS, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".dylib")) sign(join(macOS, entry.name))
  }
  sign(folder, "--entitlements", join(release, "app-entitlements.plist"))
  checkApp(folder)
}

export function unsignedPrograms(folder) {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => isMachO(path) && !isOurs(path))
}

function isMachO(path) {
  const file = openSync(path, "r")
  const start = Buffer.alloc(4)
  readSync(file, start, 0, 4, 0)
  closeSync(file)
  return MACH_O.has(start.toString("hex"))
}

function isOurs(path) {
  const requirement = `=anchor apple generic and certificate leaf[subject.OU] = ${IDENTITY.team}`
  return spawnSync("codesign", ["--verify", "--strict", `-R${requirement}`, path]).status === 0
}

function ourCertificate() {
  const list = execFileSync("security", ["find-identity", "-v", "-p", "codesigning"], {
    encoding: "utf8"
  })
  const line = list
    .split("\n")
    .find(
      (each) => each.includes('"Developer ID Application:') && each.includes(`(${IDENTITY.team})`)
    )
  if (line === undefined)
    throw new Error(`No Developer ID certificate of team ${IDENTITY.team} here`)
  return line.trim().split(" ")[1]
}

export function checkApp(folder) {
  const verify = ["--verify", "--deep", "--strict", `-R=${DESIGNATED_REQUIREMENT}`, folder]
  execFileSync("codesign", verify, { stdio: "inherit" })
}

export function designatedRequirement(folder) {
  const text = execFileSync("codesign", ["-d", "-r-", folder], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"]
  })
  return text.slice(text.indexOf("designated =>")).trim()
}
