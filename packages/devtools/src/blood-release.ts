import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { constants, createReadStream, readFileSync } from "node:fs"
import { access, rm, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"

export type BloodUse = "client" | "mac" | "portable" | "server"

export interface BloodRelease {
  readonly version: string
  readonly url: string
  readonly sha256: string
  readonly executable: string
}

export interface ZigRelease {
  readonly version: string
  readonly url: string
  readonly sha256: string
  readonly executable: string
}

interface BloodLock {
  readonly versions: Readonly<Record<BloodUse, string>>
  readonly archives: Pins<{ readonly suffix: string; readonly sha256: string }>
  readonly zig: {
    readonly version: string
    readonly archives: Pin<{ readonly name: string; readonly sha256: string }>
  }
}

type Pin<Archive> = Readonly<Record<string, Archive | undefined>>
type Pins<Archive> = Readonly<Record<string, Pin<Archive> | undefined>>
type Fetch = (url: string) => Promise<Response>

const lockFile = new URL("../../../scripts/blood.lock.json", import.meta.url)
const bloodDownloads = "https://github.com/anomalyco/blood/releases/download"
const zigDownloads = "https://ziglang.org/download"
const run = promisify(execFile)

export const clientUse = (platform: string = process.platform): BloodUse =>
  platform === "darwin" ? "mac" : "portable"

export function bloodRelease(
  use: BloodUse,
  platform: string = process.platform,
  arch: string = process.arch
): BloodRelease {
  const { versions, archives } = readLock()
  const version = versions[use]
  const target = `${platform}-${arch}`
  const archive = archives[version]?.[target]
  if (archive === undefined) throw new Error(`Unsupported Blood platform: ${target}`)

  return {
    version,
    url: `${bloodDownloads}/v${version}/blood-${version}-${archive.suffix}`,
    sha256: archive.sha256,
    executable: platform === "win32" ? "bin/blood.exe" : "blood"
  }
}

export function zigRelease(
  platform: string = process.platform,
  arch: string = process.arch
): ZigRelease {
  const { version, archives } = readLock().zig
  const target = `${platform}-${arch}`
  const archive = archives[target]
  if (archive === undefined) throw new Error(`Unsupported Zig platform: ${target}`)

  return {
    version,
    url: `${zigDownloads}/${version}/${archive.name}.${platform === "win32" ? "zip" : "tar.xz"}`,
    sha256: archive.sha256,
    executable: `${archive.name}/${platform === "win32" ? "zig.exe" : "zig"}`
  }
}

export async function unpackBlood(
  release: BloodRelease,
  directory: string,
  fetch: Fetch = globalThis.fetch
): Promise<string> {
  await unpack("Blood", release, directory, fetch)
  const store = release.executable === "bin/blood.exe" ? "share/blood/std-store" : "std-store"
  for (const name of [store, "share"]) {
    if (!(await isDirectory(join(directory, name))))
      throw new Error(`Missing Blood directory: ${name}`)
  }
  return join(directory, release.executable)
}

export async function unpackZig(
  release: ZigRelease,
  directory: string,
  fetch: Fetch = globalThis.fetch
): Promise<string> {
  await unpack("Zig", release, directory, fetch)
  return join(directory, release.executable)
}

function readLock(): BloodLock {
  const lock: unknown = JSON.parse(readFileSync(lockFile, "utf8"))
  if (!isBloodLock(lock)) throw new Error("scripts/blood.lock.json is missing its pins")

  return lock
}

function isBloodLock(value: unknown): value is BloodLock {
  return ["versions", "archives", "zig"].every((name) => isRecord(value) && isRecord(value[name]))
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null

async function unpack(
  name: string,
  release: BloodRelease | ZigRelease,
  directory: string,
  fetch: Fetch
): Promise<void> {
  const archive = join(directory, "archive")
  await download(name, release.url, archive, fetch)
  if ((await sha256Of(archive)) !== release.sha256)
    throw new Error(`${name} archive SHA-256 mismatch`)

  await extract(directory)
  await rm(archive)
  if (!(await isExecutable(join(directory, release.executable))))
    throw new Error(`Missing ${name} executable: ${release.executable}`)
}

async function download(name: string, url: string, archive: string, fetch: Fetch): Promise<void> {
  const failed = (): never => {
    throw new Error(`${name} archive download failed`)
  }
  const response = await fetch(url).catch(failed)
  if (!response.ok) throw new Error(`${name} download failed (HTTP ${response.status})`)
  if (response.body === null) throw new Error(`Empty ${name} download`)

  await writeFile(archive, response.body, { flag: "wx" }).catch(failed)
}

async function sha256Of(path: string): Promise<string> {
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest("hex")
}

async function extract(directory: string): Promise<void> {
  const { SystemRoot } = process.env
  if (process.platform === "win32" && SystemRoot !== undefined) {
    const tar = join(SystemRoot, "System32", "tar.exe")
    await run(tar, ["-xf", "archive"], { cwd: directory, env: { SystemRoot } })
    return
  }
  await run("/usr/bin/tar", ["-xf", "archive"], { cwd: directory })
}

async function isExecutable(path: string): Promise<boolean> {
  const isFile = await stat(path).then(
    (found) => found.isFile(),
    () => false
  )
  if (!isFile) return false

  return access(path, constants.X_OK).then(
    () => true,
    () => false
  )
}

const isDirectory = (path: string): Promise<boolean> =>
  stat(path).then(
    (found) => found.isDirectory(),
    () => false
  )
