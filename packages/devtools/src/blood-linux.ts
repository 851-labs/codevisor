import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdir, readdir, readlink, rm, symlink, writeFile } from "node:fs/promises"
import { dirname, join, relative } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { promisify } from "node:util"

import { pathExists } from "./files.ts"

export interface PinnedPackages {
  readonly source: string
  readonly packages: Readonly<Record<string, Readonly<Record<string, string>>>>
}

export interface PinnedCheckout {
  readonly repository: string
  readonly commit: string
  readonly submodules?: ReadonlyArray<string>
}

type Download = (url: string) => Promise<Response>

export interface DownloadOptions {
  readonly download?: Download
  readonly pause?: () => Promise<unknown>
}

const rounds = 4
const retryMilliseconds = 3000

const run = promisify(execFile)
const clangs = ["clang", ...[23, 22, 21, 20, 19, 18, 17, 16].map((version) => `clang-${version}`)]

export function portable(
  compiler: string,
  environment: Readonly<Record<string, string | undefined>> = process.env
): Record<string, string> {
  return {
    BLOOD_CC: compiler,
    BLOOD_NO_RELR: "1",
    BLOOD_CPU: environment.BLOOD_CPU ?? "generic"
  }
}

export async function findClang(
  oldest: number,
  search: string = process.env.PATH ?? ""
): Promise<string> {
  for (const name of clangs) {
    const clang = await onPath(name, search)
    if (clang !== undefined && (await versionOf(clang)) >= oldest) return clang
  }
  throw new Error(`Install clang ${oldest} or newer and lld to build on Linux`)
}

export async function onPath(
  name: string,
  search: string = process.env.PATH ?? ""
): Promise<string | undefined> {
  for (const folder of search.split(":").filter(Boolean)) {
    if (await pathExists(join(folder, name))) return join(folder, name)
  }
  return undefined
}

async function versionOf(clang: string): Promise<number> {
  const { stdout } = await run(clang, ["-dumpversion"])
  return Number.parseInt(stdout, 10)
}

export async function unpackSysroot(
  root: string,
  pins: PinnedPackages,
  architecture: string,
  options: DownloadOptions = {}
): Promise<void> {
  const pinned = Object.entries(pins.packages[architecture] ?? {})
  if (pinned.length === 0) throw new Error(`No packages are pinned for ${architecture}`)
  for (const [path, sha256] of pinned) {
    const url = new URL(path, `${pins.source}/`).href
    await unpackPackage(root, await pinnedBytes([url], sha256, options))
  }
  await makeLinksRelative(root, root)
}

export async function pinnedBytes(
  places: ReadonlyArray<string>,
  sha256: string,
  { download = fetch, pause = () => sleep(retryMilliseconds) }: DownloadOptions = {}
): Promise<Buffer> {
  const problems: Array<string> = []
  for (let round = 0; round < rounds; round++) {
    if (round > 0) await pause()
    for (const url of places) {
      const answer = await bytesFrom(url, sha256, download).catch(reasonOf)
      if (typeof answer !== "string") return answer
      problems.push(answer)
    }
  }
  throw new Error(problems.join("\n"))
}

export async function checkOut(
  folder: string,
  { repository, commit, submodules = [] }: PinnedCheckout
): Promise<void> {
  const git = (...words: ReadonlyArray<string>) => run("git", ["-C", folder, ...words])
  await mkdir(folder, { recursive: true })
  await git("init", "--quiet")
  await git("fetch", "--quiet", "--depth", "1", repository, commit)
  await git("-c", "advice.detachedHead=false", "checkout", "--quiet", commit)
  for (const path of submodules) {
    await git("submodule", "--quiet", "update", "--init", "--depth", "1", path)
  }
}

async function bytesFrom(
  url: string,
  sha256: string,
  download: Download
): Promise<Buffer | string> {
  const response = await download(url)
  if (!response.ok) return `${url} answered ${response.status}`
  const bytes = Buffer.from(await response.arrayBuffer())
  const found = createHash("sha256").update(bytes).digest("hex")
  return found === sha256 ? bytes : `${url} doesn't match its pinned SHA-256`
}

function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  return error.cause === undefined ? error.message : `${error.message}: ${reasonOf(error.cause)}`
}

async function unpackPackage(root: string, bytes: Buffer): Promise<void> {
  const work = join(root, ".package")
  await mkdir(work, { recursive: true })
  await writeFile(join(work, "package.deb"), bytes)
  await run("ar", ["x", "package.deb"], { cwd: work })
  await run("tar", ["-xJf", join(work, "data.tar.xz"), "-C", root])
  await rm(work, { recursive: true })
}

async function makeLinksRelative(root: string, folder: string): Promise<void> {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) await makeLinksRelative(root, path)
    if (!entry.isSymbolicLink()) continue
    const target = await readlink(path)
    if (!target.startsWith("/")) continue
    await rm(path)
    await symlink(relative(dirname(path), join(root, target)), path)
  }
}
