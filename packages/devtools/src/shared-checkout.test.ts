import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { chmod, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { onTestFinished, test } from "vitest"

import { shareLargeFiles } from "./shared-checkout.ts"

const minimumBytes = 1000
const onMac = test.skipIf(process.platform !== "darwin")

async function checkout() {
  const root = await mkdtemp(join(tmpdir(), "codevisor-shared-checkout-"))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const git = (...words: ReadonlyArray<string>) =>
    execFileSync("git", ["-C", root, ...words], { encoding: "utf8" })
  git("init", "-q")
  await writeFile(join(root, ".gitignore"), "store\n")
  await writeFile(join(root, "large.c"), "a".repeat(2000))
  await writeFile(join(root, "tool"), "b".repeat(3000))
  await chmod(join(root, "tool"), 0o755)
  await writeFile(join(root, "small.c"), "c")
  git("add", ".")
  return { root, git, store: join(root, "store") }
}

onMac("large files share their disk blocks and Git sees no change", async () => {
  const { root, git, store } = await checkout()

  const shared = await shareLargeFiles(root, store, minimumBytes)

  assert.deepEqual(shared, { files: 2, bytes: 5000 })
  assert.equal((await readdir(store)).length, 2)
  assert.equal(git("diff-files", "--name-only"), "")
  assert.equal(await readFile(join(root, "large.c"), "utf8"), "a".repeat(2000))
  assert.equal((await stat(join(root, "tool"))).mode & 0o777, 0o755)
})

onMac("a later edit stays out of the store", async () => {
  const { root, store } = await checkout()
  await shareLargeFiles(root, store, minimumBytes)

  await writeFile(join(root, "large.c"), "edited".repeat(500))
  const again = await shareLargeFiles(root, store, minimumBytes)

  assert.deepEqual(again, { files: 1, bytes: 3000 })
  assert.equal(await readFile(join(root, "large.c"), "utf8"), "edited".repeat(500))
  assert.equal((await readdir(store)).length, 2)
})

onMac("a damaged stored file never replaces a checked-out one", async () => {
  const { root, git, store } = await checkout()
  await shareLargeFiles(root, store, minimumBytes)
  const blob = git("rev-parse", ":large.c").trim()
  await writeFile(join(store, blob, "file"), "damaged")

  const again = await shareLargeFiles(root, store, minimumBytes)

  assert.equal(again.files, 1)
  assert.equal(await readFile(join(root, "large.c"), "utf8"), "a".repeat(2000))
})
