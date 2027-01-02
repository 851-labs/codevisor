import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { withArtifactLock } from "../../../devtools/src/artifact-lock.ts"
import { chromiumArtifactsRoot, chromiumVersion } from "../../../devtools/src/chromium-artifact.ts"

import { layModelViewer } from "./model-viewer.mjs"

export const PROGRAM = "codevisor-browser"
const root = join(import.meta.dirname, "../../../..")
const webview = join(root, "packages/blood/webview")
const output = join(root, "build/browser")
const viewer = join(root, "packages/model-viewer/src")

export async function buildBrowser({ system, archive, tools, prepare = () => {}, isPart, compile, finish = () => {} }) {
  const chromium = await fetchChromium(archive, tools, prepare)
  const folders = [join(webview, "browser"), join(webview, system, "browser")]
  const sources = folders.flatMap(filesIn)
  const script = join(import.meta.dirname, `${system}.mjs`)
  const models = ["viewer.ts", "load.ts", "model.ts", "scene.ts"].map((name) => join(viewer, name))
  const key = keyOf([import.meta.filename, script, join(webview, "protocol.h"), join(webview, "heard.h"), ...sources, ...models], chromium)
  const stamp = join(output, "stamp")
  if (existsSync(stamp) && readFileSync(stamp, "utf8") === key) return
  clear(stamp)
  mkdirSync(output, { recursive: true })
  compile({ chromium, output, sources: sources.filter((name) => name.endsWith(".c")) })
  lay(join(chromium, "Release"), isPart)
  lay(join(chromium, "Resources"), (name) => /\.(pak|dat)$/.test(name))
  mkdirSync(join(output, "locales"))
  lay(join(chromium, "Resources/locales"), (name) => name.endsWith(".pak"), "locales")
  for (const name of ["LICENSE.txt", "CREDITS.html"]) copyFileSync(join(chromium, name), join(output, `Chromium ${name}`))
  layModelViewer(output)
  finish({ chromium, output })
  writeFileSync(stamp, key)
}

function filesIn(folder) {
  const all = readdirSync(folder, { recursive: true, withFileTypes: true })
  return all.filter((one) => one.isFile()).map((one) => join(one.parentPath, one.name)).toSorted()
}

async function fetchChromium({ platform, sha1 }, { curl, tar }, prepare) {
  const store = chromiumArtifactsRoot()
  const name = `cef_binary_${chromiumVersion}_${platform}_minimal`
  const folder = join(store, name)
  if (existsSync(folder)) return folder
  mkdirSync(store, { recursive: true })
  await withArtifactLock(join(store, ".lock"), () => {
    if (existsSync(folder)) return
    const staging = mkdtempSync(join(store, "fetching-"))
    const file = join(staging, "chromium.tar.bz2")
    console.error("Fetching Chromium once for every checkout on this computer")
    const url = `https://cef-builds.spotifycdn.com/${encodeURIComponent(name)}.tar.bz2`
    execFileSync(curl, ["--fail", "--silent", "--show-error", "--location", "--retry", "3", "--output", file, url], { stdio: "inherit" })
    const sum = createHash("sha1").update(readFileSync(file)).digest("hex")
    if (sum !== sha1) throw new Error(`${url} isn't the pinned Chromium`)
    execFileSync(tar, ["-xjf", file, "-C", staging], { stdio: "inherit" })
    prepare(join(staging, name))
    renameSync(join(staging, name), folder)
    rmSync(staging, { recursive: true })
  })
  return folder
}

function keyOf(files, chromium) {
  const hash = createHash("sha256").update(chromium)
  for (const file of files) hash.update(readFileSync(file))
  return hash.digest("hex")
}

function clear(stamp) {
  rmSync(stamp, { force: true })
  try {
    rmSync(output, { recursive: true, force: true })
  } catch (error) {
    throw new Error("A client of this folder still shows web pages. Close it, then try again.", { cause: error })
  }
}

function lay(from, isWanted, to = ".") {
  for (const name of readdirSync(from)) {
    const file = join(from, name)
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
