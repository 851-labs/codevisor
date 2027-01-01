import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { withArtifactLock } from "../../../devtools/src/artifact-lock.ts"
import { chromiumArtifactsRoot, chromiumVersion } from "../../../devtools/src/chromium-artifact.ts"

const ARCHIVES = {
  x64: { platform: "windows64", sha1: "303b58a428888c226e34ab329d412f9ac1a0c22c", target: "x86_64-pc-windows-msvc" },
  arm64: { platform: "windowsarm64", sha1: "af10614806a1a7b5a4cf63b14e9d6fe4c54454a9", target: "aarch64-pc-windows-msvc" }
}
const PROGRAM = "codevisor-browser"
const BOOTSTRAP = "bootstrap.exe"
const LIBRARIES = ["user32", "gdi32", "ole32", "shell32", "shlwapi", "crypt32", "bcrypt", "windowscodecs", "uuid", "advapi32", "delayimp"]
const TAR = `${process.env.SystemRoot}\\System32\\tar.exe`
const root = join(import.meta.dirname, "../../../..")
const source = join(root, "packages/blood/webview/windows/browser")
const output = join(root, "build/browser")

const archive = ARCHIVES[process.env.CODEVISOR_BUILD_ARCH ?? process.arch]
if (process.platform !== "win32" || archive === undefined) throw new Error("This builds the browser for Windows on Windows")
const chromium = await fetchChromium()
const key = keyOf()
const stamp = join(output, "stamp")
if (!existsSync(stamp) || readFileSync(stamp, "utf8") !== key) build()

async function fetchChromium() {
  const store = chromiumArtifactsRoot()
  const name = `cef_binary_${chromiumVersion}_${archive.platform}_minimal`
  const folder = join(store, name)
  if (existsSync(folder)) return folder
  mkdirSync(store, { recursive: true })
  await withArtifactLock(join(store, ".lock"), () => {
    if (existsSync(folder)) return
    const staging = mkdtempSync(join(store, "fetching-"))
    const file = join(staging, "chromium.tar.bz2")
    console.error("Fetching Chromium once for every checkout on this computer")
    const url = `https://cef-builds.spotifycdn.com/${encodeURIComponent(name)}.tar.bz2`
    execFileSync("curl.exe", ["--fail", "--silent", "--show-error", "--location", "--retry", "3", "--output", file, url], { stdio: "inherit" })
    const sum = createHash("sha1").update(readFileSync(file)).digest("hex")
    if (sum !== archive.sha1) throw new Error(`${url} isn't the pinned Chromium`)
    execFileSync(TAR, ["-xjf", file, "-C", staging], { stdio: "inherit" })
    renameSync(join(staging, name), folder)
    rmSync(staging, { recursive: true })
  })
  return folder
}

function keyOf() {
  const hash = createHash("sha256").update(chromium)
  const own = [import.meta.filename, join(source, "../protocol.h"), ...readdirSync(source).map((name) => join(source, name))]
  for (const file of own) hash.update(readFileSync(file))
  return hash.digest("hex")
}

function build() {
  clear()
  mkdirSync(output, { recursive: true })
  compile()
  lay("Release", (name) => /\.(dll|bin|json)$/.test(name))
  lay("Resources", (name) => /\.(pak|dat)$/.test(name))
  mkdirSync(join(output, "locales"))
  lay("Resources/locales", (name) => name.endsWith(".pak"), "locales")
  copyFileSync(join(chromium, "Release", BOOTSTRAP), join(output, `${PROGRAM}.exe`))
  for (const name of ["LICENSE.txt", "CREDITS.html"]) copyFileSync(join(chromium, name), join(output, `Chromium ${name}`))
  writeFileSync(stamp, key)
}

function clear() {
  rmSync(stamp, { force: true })
  try {
    rmSync(output, { recursive: true, force: true })
  } catch (error) {
    throw new Error("A client of this folder still shows web pages. Close it, then try again.", { cause: error })
  }
}

function compile() {
  const library = join(output, `${PROGRAM}.dll`)
  const sources = readdirSync(source).filter((name) => name.endsWith(".c"))
  const flags = [`--target=${archive.target}`, "-std=c23", "-O2", "-fms-runtime-lib=static", "-Wall", "-Werror", "-D_CRT_SECURE_NO_WARNINGS", `-I${chromium}`]
  const linked = [join(chromium, "Release/libcef.lib"), ...LIBRARIES.map((name) => `-l${name}`), "-Xlinker", "-delayload:libcef.dll"]
  execFileSync(process.env.BLOOD_CC ?? "clang", [...flags, "-shared", ...sources, "-o", library, ...linked], { cwd: source, stdio: "inherit" })
  for (const ending of ["lib", "exp"]) rmSync(join(output, `${PROGRAM}.${ending}`), { force: true })
}

function lay(from, isWanted, to = ".") {
  for (const name of readdirSync(join(chromium, from))) {
    const file = join(chromium, from, name)
    if (!isWanted(name) || !statSync(file).isFile()) continue
    place(file, join(output, to, name))
  }
}

function place(file, to) {
  try {
    linkSync(file, to)
  } catch (error) {
    if (error.code !== "EXDEV") throw error
    copyFileSync(file, to)
  }
}
