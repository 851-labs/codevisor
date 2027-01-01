import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { chmod, lstat, readFile, rename, rm } from "node:fs/promises"
import { dirname, join } from "node:path"
import { promisify } from "node:util"

import { cloneTree, ensureStoreEntry, pruneStore, touchStoreEntry } from "./apfs-clone.ts"

const exec = promisify(execFile)

export const SHARED_FILE_BYTES = 256 * 1024
const gitOutputBytes = 64 * 1024 * 1024
const storedName = "file"

export interface SharedCheckout {
  readonly files: number
  readonly bytes: number
}

interface TrackedFile {
  readonly path: string
  readonly blob: string
}

export async function shareLargeFiles(
  root: string,
  store: string,
  minimumBytes = SHARED_FILE_BYTES
): Promise<SharedCheckout> {
  const shared = { files: 0, bytes: 0 }
  for (const file of await unchangedFiles(root)) {
    const path = join(root, file.path)
    const info = await lstat(path).catch(() => undefined)
    if (info === undefined || !info.isFile() || info.size < minimumBytes) continue

    const entry = await ensureStoreEntry(store, file.blob, (staging) =>
      cloneTree(path, join(staging, storedName))
    )
    await touchStoreEntry(store, file.blob)
    if (!(await replaceWithClone(join(entry, storedName), path, info.mode))) continue

    shared.files += 1
    shared.bytes += info.size
  }
  await pruneStore(store)
  await git(root, ["update-index", "-q", "--refresh"]).catch(() => {})
  return shared
}

async function replaceWithClone(stored: string, path: string, mode: number): Promise<boolean> {
  const [wanted, found] = await Promise.all([readFile(path), readFile(stored)])
  if (!wanted.equals(found)) return false

  const incoming = join(dirname(path), `.shared-${randomUUID()}`)
  try {
    await cloneTree(stored, incoming)
    await chmod(incoming, mode & 0o7777)
    await rename(incoming, path)
  } finally {
    await rm(incoming, { force: true })
  }
  return true
}

async function unchangedFiles(root: string): Promise<Array<TrackedFile>> {
  const [tracked, changed] = await Promise.all([
    git(root, ["ls-files", "-s", "-z"]),
    git(root, ["diff-files", "--name-only", "-z"])
  ])
  const skipped = new Set(changed.split("\0"))
  return tracked.split("\0").flatMap((line) => {
    const match = /^100(?:644|755) ([0-9a-f]+) 0\t([^]+)$/.exec(line)
    if (match === null) return []

    const [, blob = "", path = ""] = match
    return skipped.has(path) ? [] : [{ path, blob }]
  })
}

async function git(root: string, words: ReadonlyArray<string>): Promise<string> {
  const { stdout } = await exec("git", ["-C", root, ...words], { maxBuffer: gitOutputBytes })
  return stdout
}
