import assert from "node:assert/strict"
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { onTestFinished, test } from "vitest"

import { STORE_RETENTION_MS } from "./apfs-clone.ts"
import { debuggerPrefixMapName, prepareCompilationCache } from "./compilation-cache.ts"
import { developmentLayout } from "./dev-layout.ts"

const day = 24 * 60 * 60 * 1000

async function scratchWorktree() {
  const root = await mkdtemp(join(tmpdir(), "codevisor-compilation-cache-"))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const repoRoot = join(root, "worktree")
  const store = join(root, "artifacts", "xcode-compilation-cache")
  return {
    store,
    layout: developmentLayout(repoRoot, { CODEVISOR_COMPILATION_CACHE: store })
  }
}

async function storeLastUsed(store: string, daysAgo: number, now: number) {
  await mkdir(join(store, "builtin"), { recursive: true })
  await writeFile(join(store, "builtin", "data.v1"), "cached outputs")
  const date = new Date(now - daysAgo * day)
  await utimes(store, date, date)
}

test("a build tells the debugger where this worktree's mapped sources live", async () => {
  const { layout } = await scratchWorktree()

  await prepareCompilationCache(layout)

  const map = JSON.parse(await readFile(join(layout.build.root, debuggerPrefixMapName), "utf8"))
  assert.deepEqual(map, { "/^root": layout.repoRoot })
})

test("a store used within 30 days is kept and marked used again", async () => {
  const { layout, store } = await scratchWorktree()
  const now = Date.now()
  await storeLastUsed(store, 29, now)

  await prepareCompilationCache(layout, now)

  assert.deepEqual(await readdir(join(store, "builtin")), ["data.v1"])
  assert.equal((await stat(store)).mtimeMs, now)
})

test("a store unused for 30 days is discarded before the next build uses it", async () => {
  const { layout, store } = await scratchWorktree()
  const now = Date.now()
  await storeLastUsed(store, STORE_RETENTION_MS / day, now)

  await prepareCompilationCache(layout, now)

  assert.deepEqual(await readdir(store), [])
  assert.deepEqual(await readdir(join(store, "..")), ["xcode-compilation-cache"])
})
