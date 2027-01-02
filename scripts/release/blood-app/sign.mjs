import { execFileSync, spawnSync } from "node:child_process"
import { closeSync, existsSync, openSync, readdirSync, readSync } from "node:fs"
import { basename, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { DESIGNATED_REQUIREMENT, IDENTITY, SERVER_PROGRAM } from "./identity.mjs"

const release = join(import.meta.dirname, "..")
const MACH_O = new Set(["cffaedfe", "cafebabe"])
const AD_HOC = "-"

export const ENTITLEMENTS = {
  app: join(release, "app-entitlements.plist"),
  node: join(release, "node-entitlements.plist"),
  renderer: join(release, "../../apps/macos/ChromiumHelper/entitlements.plist")
}

export function signApp(folder, { identity = ourCertificate() } = {}) {
  const hardened = identity === AD_HOC ? [] : ["--options", "runtime", "--timestamp"]
  const sign = (path, ...more) =>
    execFileSync(
      join(release, "codesign-with-timestamp-retry.sh"),
      ["--force", ...hardened, "--sign", identity, ...more, path],
      { stdio: "inherit", timeout: 120_000 }
    )
  const server = join(folder, SERVER_PROGRAM)
  for (const program of unsignedPrograms(join(folder, "Contents/Resources/server"))) {
    if (program === server) continue
    const isNode = basename(program) === "node"
    sign(program, ...(isNode ? ["--entitlements", ENTITLEMENTS.node] : []))
  }
  if (existsSync(server)) sign(server, "--identifier", IDENTITY.bundleIdentifier)
  const updater = join(folder, "Contents/Helpers/codevisor-update")
  if (existsSync(updater)) sign(updater, "--identifier", `${IDENTITY.bundleIdentifier}.update`)
  signBrowser(join(folder, "Contents/Frameworks"), sign)
  for (const library of librariesIn(join(folder, "Contents/MacOS"))) sign(library)
  sign(folder, "--entitlements", ENTITLEMENTS.app)
  if (identity === AD_HOC) execFileSync("codesign", ["--verify", "--deep", "--strict", folder])
  else checkApp(folder)
}

function signBrowser(frameworks, sign) {
  if (!existsSync(frameworks)) return
  for (const name of readdirSync(frameworks)) {
    const path = join(frameworks, name)
    if (!name.endsWith(".framework")) continue
    for (const library of librariesIn(join(path, "Versions/A/Libraries"))) sign(library)
    sign(path)
  }
  for (const library of librariesIn(frameworks)) sign(library)
  for (const name of readdirSync(frameworks)) {
    if (!name.endsWith(".app")) continue
    const writesCode = name.endsWith("(Renderer).app")
    const more = writesCode ? ["--entitlements", ENTITLEMENTS.renderer] : []
    sign(join(frameworks, name), ...more)
  }
}

function librariesIn(folder) {
  if (!existsSync(folder)) return []
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".dylib"))
    .map((entry) => join(folder, entry.name))
}

export function unsignedPrograms(folder) {
  return programsIn(folder).filter((path) => !isOurs(path))
}

export function programsIn(folder) {
  if (!existsSync(folder)) return []
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter(isMachO)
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

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [folder, identity] = process.argv.slice(2)
  if (folder === undefined) throw new Error("usage: sign.mjs <Codevisor.app> [<certificate>]")
  signApp(resolve(folder), { identity })
}
