import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it, onTestFinished } from "vitest"

import { pinRunnerFiles } from "./runner-files.js"

const installedRunner = (): { readonly root: string; readonly entry: string } => {
  const root = mkdtempSync(join(tmpdir(), "runner-files-"))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const entry = join(root, "main.js")
  writeFileSync(entry, "booted version")
  return { root, entry }
}

describe("the runner files a server booted with", () => {
  it("are still the ones on disk until an update replaces them", () => {
    const { root, entry } = installedRunner()
    const pinned = pinRunnerFiles(entry)
    expect(pinned.unchanged()).toBe(true)

    const next = join(root, "main.next.js")
    writeFileSync(next, "booted version")
    renameSync(next, entry)

    expect(pinned.unchanged()).toBe(false)
  })

  it("are gone once an update removes them", () => {
    const { entry } = installedRunner()
    const pinned = pinRunnerFiles(entry)

    rmSync(entry)

    expect(pinned.unchanged()).toBe(false)
  })

  it("can't be started when they were missing at boot", () => {
    const { root } = installedRunner()

    expect(pinRunnerFiles(join(root, "missing.js")).unchanged()).toBe(false)
  })
})
