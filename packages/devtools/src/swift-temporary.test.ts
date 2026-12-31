import assert from "node:assert/strict"
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { onTestFinished, test } from "vitest"

import { runHeavy } from "./cpu-queue.ts"
import { runsSwift, swiftTemporaryFolder } from "./swift-temporary.ts"

async function temporaryParent(): Promise<string> {
  const parent = await mkdtemp(join(tmpdir(), "codevisor-swift-temporary-"))
  onTestFinished(() => rm(parent, { recursive: true, force: true }))
  return parent
}

test("Swift's leftovers go after a day; its locks and everything outside stay", async () => {
  const parent = await temporaryParent()
  const folder = swiftTemporaryFolder(parent)
  const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
  const old = ["cv-swift/TemporaryDirectory.old", "TemporaryDirectory.outside"]
  for (const name of [...old, "cv-swift/TemporaryDirectory.new"]) await mkdir(join(parent, name))
  await writeFile(join(folder, "TemporaryDirectory.old/.keep-directory"), "")
  await writeFile(join(folder, "build.lock"), "")
  for (const name of [...old, "cv-swift/build.lock"])
    await utimes(join(parent, name), twoDaysAgo, twoDaysAgo)

  swiftTemporaryFolder(parent)

  assert.deepEqual((await readdir(folder)).toSorted(), ["TemporaryDirectory.new", "build.lock"])
  assert.deepEqual((await readdir(parent)).toSorted(), ["TemporaryDirectory.outside", "cv-swift"])
})

test("a Swift command inside another uses the same folder", async () => {
  const folder = swiftTemporaryFolder(await temporaryParent())

  assert.equal(swiftTemporaryFolder(folder), folder)
})

test("Swift is recognized by its command, also through xcrun", () => {
  assert.equal(runsSwift("/usr/bin/xcodebuild", []), true)
  assert.equal(runsSwift("xcrun", ["swift", "build"]), true)
  assert.equal(runsSwift("xcrun", ["simctl", "list"]), false)
  assert.equal(runsSwift("node", ["swift"]), false)
})

test.runIf(process.platform === "darwin")("the queue gives Swift its own folder", async () => {
  const parent = await temporaryParent()
  const swift = join(parent, "swift")
  await writeFile(swift, '#!/bin/sh\ntouch "$TMPDIR/seen"\n', { mode: 0o755 })

  await runHeavy(swift, [], { spawn: { env: { ...process.env, TMPDIR: parent } } })

  assert.deepEqual((await readdir(join(parent, "cv-swift"))).toSorted(), ["seen"])
})
