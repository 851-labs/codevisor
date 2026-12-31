import { execFile } from "node:child_process"
import { mkdir } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"

import { ensureStoreEntry, pruneStore, touchStoreEntry } from "./apfs-clone.ts"
import { withArtifactLock } from "./artifact-lock.ts"
import { bloodRelease, type BloodUse, unpackBlood } from "./blood-release.ts"
import { pathExists } from "./files.ts"

export interface Blood {
  readonly tool: string
  readonly environment: Readonly<Record<string, string>>
}

export interface BloodOptions {
  readonly environment?: Environment
  readonly unpack?: typeof unpackBlood
}

type Environment = Readonly<Record<string, string | undefined>>

const cacheLimitGigabytes = 10
const pinnedCompiler = { BLOOD_TOOLCHAIN: "local" }
const run = promisify(execFile)

export async function ensureBlood(
  use: BloodUse,
  { environment = process.env, unpack = unpackBlood }: BloodOptions = {}
): Promise<Blood> {
  const root = bloodArtifactsRoot(environment)
  const tool = environment.BLOOD_BIN || (await ensureToolchain(use, root, unpack))
  const cache = environment.BLOOD_CACHE_DIR || (await sharedCache(root, tool))
  return {
    tool,
    environment: {
      ...pinnedCompiler,
      BLOOD_BIN: tool,
      BLOOD_CACHE_DIR: cache,
      BLOOD_CACHE_MAX_GB: environment.BLOOD_CACHE_MAX_GB || String(cacheLimitGigabytes)
    }
  }
}

export function bloodArtifactsRoot(environment: Environment = process.env): string {
  return (
    environment.CODEVISOR_BLOOD_ARTIFACTS_ROOT ??
    join(homedir(), ".codevisor-development", "artifacts", "blood")
  )
}

async function ensureToolchain(
  use: BloodUse,
  root: string,
  unpack: typeof unpackBlood
): Promise<string> {
  const release = bloodRelease(use)
  const store = join(root, "toolchains")
  const entry = `${release.version}-${process.platform}-${process.arch}`
  if (!(await pathExists(join(store, entry)))) {
    await withArtifactLock(join(store, `.${entry}.lock`), () =>
      ensureStoreEntry(store, entry, (staging) => {
        console.error(`Downloading Blood ${release.version}`)
        return unpack(release, staging)
      })
    )
  }
  await touchStoreEntry(store, entry)
  await pruneStore(store, Date.now(), new Set([entry]))
  return join(store, entry, release.executable)
}

async function sharedCache(root: string, tool: string): Promise<string> {
  const cache = join(root, "cache")
  await mkdir(cache, { recursive: true, mode: 0o700 })
  await dropStaleEntries(tool, cache)
  return cache
}

async function dropStaleEntries(tool: string, cache: string): Promise<void> {
  const limit = ["--max-gb", String(cacheLimitGigabytes)]
  await run(tool, ["cache", "prune", ...limit], {
    env: { ...process.env, ...pinnedCompiler, BLOOD_CACHE_DIR: cache }
  }).catch((error: unknown) => console.error(`Could not trim the Blood cache: ${String(error)}`))
}
