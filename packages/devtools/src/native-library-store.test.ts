import assert from "node:assert/strict"
import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { onTestFinished, test } from "vitest"

import { STORE_RETENTION_MS } from "./apfs-clone.ts"
import { sharedNativeLibrary } from "./native-library-store.ts"

async function computer() {
  const root = await mkdtemp(join(tmpdir(), "codevisor-native-library-"))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const built: Array<string> = []
  const library = (key: string) =>
    sharedNativeLibrary({
      name: "net",
      key,
      build: async (folder) => {
        built.push(key)
        await writeFile(join(folder, "net.a"), key)
      },
      environment: { CODEVISOR_BLOOD_ARTIFACTS_ROOT: root }
    })
  return { built, library, store: join(root, "libraries", "net") }
}

test("checkouts that need the same library build it once", async () => {
  const { built, library } = await computer()

  const [one, other] = await Promise.all([library("a"), library("a")])

  assert.equal(one, other)
  assert.deepEqual(built, ["a"])
  assert.equal(await readFile(join(one, "net.a"), "utf8"), "a")
})

test("checkouts with different sources keep their own library", async () => {
  const { built, library } = await computer()

  const one = await library("a")
  const other = await library("b")

  assert.notEqual(one, other)
  assert.deepEqual(built, ["a", "b"])
})

test("a build that fails leaves nothing behind and is tried again", async () => {
  const { library, store } = await computer()
  const failing = sharedNativeLibrary({
    name: "net",
    key: "a",
    build: async (folder) => {
      await writeFile(join(folder, "half.a"), "")
      throw new Error("no compiler")
    },
    environment: { CODEVISOR_BLOOD_ARTIFACTS_ROOT: join(store, "../..") }
  })

  await assert.rejects(failing, /no compiler/)

  assert.deepEqual(await readdir(store), [])
  assert.deepEqual(await readdir(await library("a")), ["net.a"])
})

test("a library nobody used for a month is removed", async () => {
  const { library, store } = await computer()
  const unused = await library("old")
  const longAgo = new Date(Date.now() - STORE_RETENTION_MS)
  await utimes(unused, longAgo, longAgo)

  await library("new")

  assert.deepEqual(await readdir(store), ["new"])
})
