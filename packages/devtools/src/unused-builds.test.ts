import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, readdir, realpath, rm, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { expect, onTestFinished, test } from "vitest"

import {
  isTimeToLook,
  markBuildUsed,
  removeUnusedBuilds,
  UNUSED_AFTER_MS,
  worktreesOf
} from "./unused-builds.ts"

const now = Date.parse("2027-01-01T12:00:00Z")
const longAgo = new Date(now - UNUSED_AFTER_MS)

async function worktree(files: ReadonlyArray<string>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "codevisor-unused-builds-")))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  for (const file of files) {
    await mkdir(dirname(join(root, file)), { recursive: true })
    await writeFile(join(root, file), "")
  }
  const everything = await readdir(root, { recursive: true })
  for (const path of everything) await utimes(join(root, path), longAgo, longAgo)
  return root
}

const appBuild = "tmp/build/macos/DerivedData/Build/Products/app"

test("an unused build goes, and what agents keep beside it stays", async () => {
  const root = await worktree([
    appBuild,
    "tmp/notes.txt",
    "build/client",
    "build/without-tests/a",
    "build/pictures/after.png",
    "build/pr.md"
  ])

  await removeUnusedBuilds({ worktrees: [root], commands: [], now })

  expect(await readdir(join(root, "tmp"))).toEqual(["notes.txt"])
  expect((await readdir(join(root, "build"))).toSorted()).toEqual(["pictures", "pr.md"])
})

test("a build that changed deep inside a while ago stays", async () => {
  const root = await worktree([appBuild, "build/client"])
  const recent = new Date(now - UNUSED_AFTER_MS + 1000)
  await utimes(join(root, dirname(appBuild)), recent, recent)
  await utimes(join(root, "build/client"), recent, recent)

  expect(await removeUnusedBuilds({ worktrees: [root], commands: [], now })).toEqual([])
})

test("a build stays while an app, a runner or a queued command of its worktree runs", async () => {
  const root = await worktree([appBuild, "build/client"])

  for (const command of [
    `${root}/${appBuild}`,
    `bun ${root}/scripts/dev-owner.mjs`,
    `node ${root}/scripts/heavy.mjs ./b check`
  ])
    expect(await removeUnusedBuilds({ worktrees: [root], commands: [command], now })).toEqual([])
})

test("closing an app counts as using its build", async () => {
  const root = await worktree([appBuild])
  await markBuildUsed(root, new Date(now))

  expect(await removeUnusedBuilds({ worktrees: [root], commands: [], now })).toEqual([])
})

test("a removal that was interrupted is finished", async () => {
  const root = await worktree(["tmp/build.unused-1/macos/app"])

  await removeUnusedBuilds({ worktrees: [root], commands: [], now })

  expect(await readdir(join(root, "tmp"))).toEqual([])
})

test("it looks once an hour", async () => {
  const stamp = join(await worktree([]), "queue/looked")

  expect(await isTimeToLook(stamp)).toBe(true)
  expect(await isTimeToLook(stamp)).toBe(false)
  expect(await isTimeToLook(stamp, Date.now() + 60 * 60_000)).toBe(true)
})

test("all worktrees of the repository are looked at", async () => {
  const root = await worktree([])
  execFileSync("git", ["-C", root, "init", "-q"])

  expect(await worktreesOf(root)).toEqual([root])
})
