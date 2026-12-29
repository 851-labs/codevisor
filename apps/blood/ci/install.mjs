import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  accessSync,
  appendFileSync,
  constants,
  createReadStream,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync
} from "node:fs"
import { writeFile } from "node:fs/promises"
import { isAbsolute, join } from "node:path"

const assets = {
  "darwin-arm64": {
    suffix: "macos-arm64.tar.gz",
    sha256: "d057a989731a975d68da322a5cee546b72dff5a0553ae9a7df0bf3cdbe2bf028"
  },
  "win32-x64": {
    suffix: "windows-x86_64.zip",
    sha256: "4ccd1918b849cb54553112a2b00e8241a4e9b2b5f195dd6adef20937a86e1ab2"
  },
  "linux-x64": {
    suffix: "linux-x86_64.tar.gz",
    sha256: "e17a873659d8efbc8b772a50fdfda5d4caa34918f03d69b7bbc519028aceda94"
  },
  "linux-arm64": {
    suffix: "linux-arm64.tar.gz",
    sha256: "668b100fa33ad18a6ecd06977bf758c0c24eccdcdf2ea8f813d37d83c7f483d9"
  }
}

export function bloodRelease(platform = process.platform, arch = process.arch) {
  const target = `${platform}-${arch}`
  const asset = assets[target]
  if (!asset) throw new Error(`Unsupported Blood platform: ${target}`)

  const version = platform === "darwin" ? "0.0.26" : "0.0.24"
  const downloads = `https://github.com/anomalyco/blood/releases/download/v${version}`
  return {
    url: `${downloads}/blood-${version}-${asset.suffix}`,
    sha256: asset.sha256,
    executable: platform === "win32" ? "bin/blood.exe" : "blood"
  }
}

export async function installBlood({
  release = bloodRelease(),
  env = process.env,
  fetch = globalThis.fetch
} = {}) {
  const runner = runnerPath(env, "RUNNER_TEMP")
  const githubEnv = runnerPath(env, "GITHUB_ENV")
  const directory = mkdtempSync(join(runner, "blood-"))
  try {
    const archive = join(directory, "archive")
    await download(release.url, archive, fetch)
    await verify(archive, release.sha256)
    extract(directory)
    rmSync(archive)

    const binary = installedBinary(directory, release.executable)
    const cache = join(directory, "cache")
    mkdirSync(cache, { mode: 0o700 })
    appendFileSync(githubEnv, `BLOOD_BIN=${binary}\nBLOOD_CACHE_DIR=${cache}\n`)
    return { BLOOD_BIN: binary, BLOOD_CACHE_DIR: cache }
  } catch (error) {
    rmSync(directory, { recursive: true, force: true })
    throw error
  }
}

function runnerPath(env, name) {
  const path = env[name]
  const valid = path && isAbsolute(path) && !/[\r\n]/.test(path)
  if (!valid) throw new Error(`Expected an absolute single-line path in ${name}`)
  return path
}

async function download(url, archive, fetch) {
  const response = await fetch(url).catch(downloadFailed)
  if (!response.ok) throw new Error(`Blood download failed (HTTP ${response.status})`)
  if (!response.body) throw new Error("Empty Blood download")
  await writeFile(archive, response.body, { flag: "wx" }).catch(downloadFailed)
}

function downloadFailed() {
  throw new Error("Blood archive download failed")
}

async function verify(archive, expected) {
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(archive)) hash.update(chunk)
  if (hash.digest("hex") !== expected) throw new Error("Blood archive SHA-256 mismatch")
}

function extract(directory) {
  const windows = process.platform === "win32"
  const tar = windows ? join(process.env.SystemRoot, "System32", "tar.exe") : "/usr/bin/tar"
  const env = windows ? { SystemRoot: process.env.SystemRoot } : {}
  execFileSync(tar, ["-xf", "archive"], { cwd: directory, env, stdio: "ignore" })
}

function installedBinary(directory, executable) {
  const binary = join(directory, executable)
  if (!lstatSync(binary, { throwIfNoEntry: false })?.isFile())
    throw new Error(`Missing Blood executable: ${executable}`)
  accessSync(binary, constants.X_OK)

  const store = executable === "bin/blood.exe" ? "share/blood/std-store" : "std-store"
  for (const name of [store, "share"]) {
    if (!lstatSync(join(directory, name), { throwIfNoEntry: false })?.isDirectory())
      throw new Error(`Missing Blood directory: ${name}`)
  }
  return binary
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) await installBlood()
