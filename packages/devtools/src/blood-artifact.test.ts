import assert from "node:assert/strict"
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { onTestFinished, test } from "vitest"

import { STORE_RETENTION_MS } from "./apfs-clone.ts"
import { ensureBlood } from "./blood-artifact.ts"
import { type BloodRelease, bloodRelease, type BloodUse } from "./blood-release.ts"

const target = `${process.platform}-${process.arch}`
const compiler = '#!/bin/sh\necho "$BLOOD_CACHE_DIR $*" >> "$(dirname "$0")/calls"\n'

async function machine({ script = compiler } = {}) {
  const root = await mkdtemp(join(tmpdir(), "codevisor-blood-artifact-"))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const downloads: Array<string> = []
  const unpack = async (release: BloodRelease, directory: string) => {
    downloads.push(release.version)
    const tool = join(directory, release.executable)
    await writeFile(tool, script, { mode: 0o755 })
    return tool
  }
  return {
    root,
    downloads,
    ensure: (use: BloodUse, environment: Record<string, string> = {}) =>
      ensureBlood(use, {
        environment: { CODEVISOR_BLOOD_ARTIFACTS_ROOT: root, ...environment },
        unpack
      })
  }
}

const toolchain = (root: string, use: BloodUse) =>
  join(root, "toolchains", `${bloodRelease(use).version}-${target}`)

test("two checkouts share one compiler and one cache", async () => {
  const { root, downloads, ensure } = await machine()

  const [one, other] = await Promise.all([ensure("server"), ensure("server")])

  assert.deepEqual(one, other)
  assert.deepEqual(downloads, [bloodRelease("server").version])
  assert.equal(one.tool, join(toolchain(root, "server"), "blood"))
  assert.deepEqual(one.environment, {
    BLOOD_BIN: one.tool,
    BLOOD_CACHE_DIR: join(root, "cache"),
    BLOOD_CACHE_MAX_GB: "8",
    BLOOD_TOOLCHAIN: "local"
  })
})

test("the client and the server share one cache whatever their versions", async () => {
  const { ensure } = await machine()

  const client = await ensure("mac")
  const server = await ensure("server")

  assert.equal(client.environment.BLOOD_CACHE_DIR, server.environment.BLOOD_CACHE_DIR)
})

test("setting up runs no command of the compiler, because its pruning breaks other builds", async () => {
  const { root, ensure } = await machine()

  const blood = await ensure("server")

  assert.deepEqual(await readdir(toolchain(root, "server")), ["blood"])
  assert.equal(blood.environment.BLOOD_TOOLCHAIN, "local")
})

test("a compiler nobody used for 30 days is removed", async () => {
  const { root, ensure } = await machine()
  await ensure("portable")
  const old = new Date(Date.now() - STORE_RETENTION_MS - 60_000)
  await utimes(toolchain(root, "portable"), old, old)

  await ensure("server")

  assert.deepEqual(await readdir(join(root, "toolchains")), [
    `${bloodRelease("server").version}-${target}`
  ])
})

test("a given compiler and cache are used as they are", async () => {
  const { root, downloads, ensure } = await machine()
  const cache = join(root, "own")
  await mkdir(cache)

  const blood = await ensure("mac", { BLOOD_BIN: "/sdk/blood", BLOOD_CACHE_DIR: cache })

  assert.equal(blood.tool, "/sdk/blood")
  assert.equal(blood.environment.BLOOD_CACHE_DIR, cache)
  assert.deepEqual(downloads, [])
  assert.deepEqual(await readdir(root), ["own"])
})
