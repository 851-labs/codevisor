import { createHash, randomUUID } from "node:crypto"
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  unlink,
  utimes,
  writeFile
} from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join, relative, resolve } from "node:path"

import { withArtifactLock } from "./artifact-lock.ts"
import { runCommand } from "./commands.ts"
import { pathExists } from "./files.ts"

type Environment = Readonly<Record<string, string | undefined>>

export interface PostgresBinaries {
  readonly root: string
  readonly initdb: string
  readonly postgres: string
}

export interface PostgresLock {
  readonly version: string
  readonly assets: Readonly<Record<string, PostgresAsset>>
}

interface PostgresAsset {
  readonly url: string
  readonly integrity: string
}

interface PinnedAsset extends PostgresAsset {
  readonly name: string
}

const completeMarker = ".codevisor-complete"
const unusedRetentionMs = 30 * 24 * 60 * 60 * 1000

export function postgresArtifactsRoot(environment: Environment = process.env): string {
  return (
    environment.CODEVISOR_POSTGRES_ARTIFACTS_ROOT ??
    join(homedir(), ".codevisor-development", "artifacts", "postgres")
  )
}

export async function ensurePostgresBinaries(
  repoRoot: string,
  environment: Environment = process.env
): Promise<PostgresBinaries> {
  const asset = pinnedAsset(await readPostgresLock(repoRoot))
  const artifactsRoot = postgresArtifactsRoot(environment)
  const root = join(artifactsRoot, asset.name)
  if (!(await isInstalled(root))) {
    await withArtifactLock(`${root}.lock`, async () => {
      if (await isInstalled(root)) return

      await install(asset, artifactsRoot, root)
    })
  }
  await markUsed(root)
  await pruneUnused(artifactsRoot, asset.name)
  return binariesIn(root)
}

export async function readPostgresLock(repoRoot: string): Promise<PostgresLock> {
  const lock: unknown = JSON.parse(
    await readFile(join(repoRoot, "scripts", "postgres.lock.json"), "utf8")
  )
  if (!isPostgresLock(lock)) throw new Error("scripts/postgres.lock.json is missing its pins")

  return lock
}

function pinnedAsset(lock: PostgresLock): PinnedAsset {
  const platform = `${process.platform}-${process.arch}`
  const asset = lock.assets[platform]
  if (asset === undefined) throw new Error(`No pinned Postgres build for ${platform}`)

  return { ...asset, name: `${lock.version}-${platform}` }
}

const binariesIn = (root: string): PostgresBinaries => ({
  root,
  initdb: join(root, "bin", "initdb"),
  postgres: join(root, "bin", "postgres")
})

const isInstalled = (root: string): Promise<boolean> => pathExists(join(root, completeMarker))

async function install(asset: PinnedAsset, artifactsRoot: string, root: string): Promise<void> {
  const staging = join(artifactsRoot, `.download-${asset.name}-${process.pid}-${randomUUID()}`)
  const archive = join(staging, "postgres.tgz")
  const extracted = join(staging, "extracted")
  console.log(`Downloading Postgres ${asset.name}`)
  await mkdir(extracted, { recursive: true })
  try {
    await download(asset, archive)
    await runCommand("tar", ["-xzf", archive, "-C", extracted], { cwd: staging })
    const packageRoot = join(extracted, "package")
    await hydrateSymlinks(packageRoot)
    await linkDuplicateLibraries(join(packageRoot, "native", "lib"))
    await writeFile(join(packageRoot, "native", completeMarker), `${asset.name}\n`)
    await rm(root, { recursive: true, force: true })
    await rename(join(packageRoot, "native"), root)
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

async function download(asset: PostgresAsset, destination: string): Promise<void> {
  const response = await fetch(asset.url)
  if (!response.ok)
    throw new Error(`Postgres download returned ${response.status} for ${asset.url}`)

  const archive = Buffer.from(await response.arrayBuffer())
  const actual = `sha512-${createHash("sha512").update(archive).digest("base64")}`
  if (actual !== asset.integrity)
    throw new Error(`Postgres checksum mismatch: expected ${asset.integrity}, received ${actual}`)

  await writeFile(destination, archive)
}

async function hydrateSymlinks(packageRoot: string): Promise<void> {
  const listed = await readFile(join(packageRoot, "native", "pg-symlinks.json"), "utf8").catch(
    () => "[]"
  )
  const links: unknown = JSON.parse(listed)
  if (!Array.isArray(links)) return

  for (const link of links.filter(isSymlinkEntry)) {
    const source = resolve(packageRoot, link.source)
    const target = resolve(packageRoot, link.target)
    await rm(target, { force: true })
    await symlink(relative(dirname(target), source), target)
  }
}

async function linkDuplicateLibraries(libraryRoot: string): Promise<void> {
  const groups = new Map<string, Array<string>>()
  for (const name of await readdir(libraryRoot)) {
    const path = join(libraryRoot, name)
    if (!(await lstat(path)).isFile()) continue

    const key = createHash("sha256")
      .update(await readFile(path))
      .digest("hex")
    groups.set(key, [...(groups.get(key) ?? []), name])
  }
  for (const names of groups.values()) await linkToLongest(libraryRoot, names)
}

async function linkToLongest(libraryRoot: string, names: ReadonlyArray<string>): Promise<void> {
  const [kept, ...duplicates] = names.toSorted((a, b) => b.length - a.length)
  if (kept === undefined) return

  for (const duplicate of duplicates) {
    await unlink(join(libraryRoot, duplicate))
    await symlink(kept, join(libraryRoot, duplicate))
  }
}

async function markUsed(root: string): Promise<void> {
  const now = new Date()
  await utimes(join(root, completeMarker), now, now)
}

async function pruneUnused(artifactsRoot: string, current: string): Promise<void> {
  for (const entry of await readdir(artifactsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === current || entry.name.startsWith(".")) continue

    const marker = join(artifactsRoot, entry.name, completeMarker)
    const lastUsed = await stat(marker).then(
      (metadata) => metadata.mtimeMs,
      () => undefined
    )
    if (lastUsed !== undefined && Date.now() - lastUsed > unusedRetentionMs)
      await rm(join(artifactsRoot, entry.name), { recursive: true, force: true })
  }
}

function isPostgresLock(value: unknown): value is PostgresLock {
  if (typeof value !== "object" || value === null) return false
  if (!("version" in value) || typeof value.version !== "string") return false

  return "assets" in value && typeof value.assets === "object" && value.assets !== null
}

function isSymlinkEntry(value: unknown): value is { source: string; target: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "source" in value &&
    "target" in value &&
    typeof value.source === "string" &&
    typeof value.target === "string"
  )
}
