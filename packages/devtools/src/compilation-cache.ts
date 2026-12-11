import { randomUUID } from "node:crypto"
import { mkdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { STORE_RETENTION_MS } from "./apfs-clone.ts"
import type { DevelopmentLayout } from "./dev-layout.ts"
import { isMissing } from "./files.ts"

const repoRootPrefix = "/^root"
const compilationCacheSizeLimit = "10G"
export const debuggerPrefixMapName = "compilation-prefix-map.json"

export function compilationCacheSettings(layout: DevelopmentLayout): Array<string> {
  const repoRootMapping = `"${layout.repoRoot}=${repoRootPrefix}"`
  return [
    "COMPILATION_CACHE_ENABLE_CACHING=YES",
    `COMPILATION_CACHE_CAS_PATH=${layout.build.compilationCache}`,
    `COMPILATION_CACHE_LIMIT_SIZE=${compilationCacheSizeLimit}`,
    "SWIFT_ENABLE_PREFIX_MAPPING=YES",
    "CLANG_ENABLE_PREFIX_MAPPING=YES",
    "SWIFT_ENABLE_PROJECT_PREFIX_MAPPING=NO",
    "CLANG_ENABLE_PROJECT_PREFIX_MAPPING=NO",
    `SWIFT_OTHER_PREFIX_MAPPINGS=${repoRootMapping}`,
    `CLANG_OTHER_PREFIX_MAPPINGS=${repoRootMapping}`
  ]
}

export async function prepareCompilationCache(
  layout: DevelopmentLayout,
  now = Date.now()
): Promise<void> {
  await discardUnusedCompilationCache(layout.build.compilationCache, now)
  await markCompilationCacheUsed(layout.build.compilationCache, now)
  await writeDebuggerPrefixMap(layout)
}

export async function discardUnusedCompilationCache(
  store: string,
  now = Date.now()
): Promise<boolean> {
  const lastUsed = await lastUse(store)
  if (lastUsed === undefined || now - lastUsed < STORE_RETENTION_MS) return false

  const discarded = `${store}.discarded-${randomUUID()}`
  try {
    await rename(store, discarded)
  } catch (error) {
    if (isMissing(error)) return false
    throw error
  }
  await rm(discarded, { recursive: true, force: true })
  return true
}

async function writeDebuggerPrefixMap(layout: DevelopmentLayout): Promise<void> {
  const path = join(layout.build.root, debuggerPrefixMapName)
  const contents = `${JSON.stringify({ [repoRootPrefix]: layout.repoRoot })}\n`
  if ((await readFile(path, "utf8").catch(() => undefined)) === contents) return

  await mkdir(layout.build.root, { recursive: true })
  await writeFile(path, contents)
}

async function markCompilationCacheUsed(store: string, now: number): Promise<void> {
  await mkdir(store, { recursive: true })
  const date = new Date(now)
  await utimes(store, date, date)
}

async function lastUse(store: string): Promise<number | undefined> {
  const info = await stat(store).catch(() => undefined)
  return info?.mtimeMs
}
