import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { makeDirectorySize, measureDirectoryFiles } from "./directory-size.js"

describe("directory size", () => {
  it("reuses a measurement for a minute, then measures again", async () => {
    let clock = 0
    let measured = 0
    const size = makeDirectorySize(
      () => Promise.resolve(++measured),
      () => clock
    )

    expect(await size("/checkout")).toBe(1)
    clock = 59_999
    expect(await size("/checkout")).toBe(1)
    clock = 60_000
    expect(await size("/checkout")).toBe(2)
  })
})

it("measures nested files without counting a directory junction or following a cycle", async () => {
  const root = await mkdtemp(join(tmpdir(), "checkout size "))
  const nested = join(root, "nested")
  try {
    await mkdir(nested)
    await writeFile(join(root, "root file"), "123")
    await writeFile(join(nested, "child"), "abcd")
    await symlink(root, join(nested, "parent"), "junction")
    expect(await measureDirectoryFiles(root)).toBe(7)
    expect(await measureDirectoryFiles(join(root, "missing"))).toBeUndefined()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
