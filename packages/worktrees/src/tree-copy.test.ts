import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it, onTestFinished } from "vitest"

import { testTempDir } from "./git-test-support.js"
import { copyTree } from "./tree-copy.js"
import { treeBytes } from "./tree-walk.js"

const folders = () => {
  const root = testTempDir(join(tmpdir(), "codevisor-copy-"))
  const source = join(root, "source")
  const destination = join(root, "destination")
  mkdirSync(source)
  return { source, destination }
}

const beforeEverything = 0
const afterEverything = Number.MAX_SAFE_INTEGER

describe("copyTree", () => {
  it("keeps contents, links, permissions and modification times", async () => {
    const { source, destination } = folders()
    mkdirSync(join(source, "bin"))
    writeFileSync(join(source, "bin/run"), "#!/bin/sh\n")
    chmodSync(join(source, "bin/run"), 0o755)
    utimesSync(join(source, "bin/run"), 1_700_000_000, 1_700_000_000)
    symlinkSync("bin/run", join(source, "shortcut"))
    linkSync(join(source, "bin/run"), join(source, "twin"))

    await copyTree({ source, destination })

    const copied = lstatSync(join(destination, "bin/run"))
    expect(readFileSync(join(destination, "bin/run"), "utf8")).toBe("#!/bin/sh\n")
    expect(copied.mode & 0o777).toBe(0o755)
    expect(copied.mtimeMs).toBe(1_700_000_000_000)
    expect(readlinkSync(join(destination, "shortcut"))).toBe("bin/run")
    expect(lstatSync(join(destination, "twin")).ino).toBe(copied.ino)
  })

  it("makes a second pass match edits, deletions and changed kinds", async () => {
    const { source, destination } = folders()
    writeFileSync(join(source, "edited"), "one")
    writeFileSync(join(source, "deleted"), "gone soon")
    writeFileSync(join(source, "becomes-folder"), "file")
    await copyTree({ source, destination })

    writeFileSync(join(source, "edited"), "two")
    rmSync(join(source, "deleted"))
    rmSync(join(source, "becomes-folder"))
    mkdirSync(join(source, "becomes-folder"))
    writeFileSync(join(source, "becomes-folder/inside"), "nested")
    await copyTree({ source, destination, trustBefore: beforeEverything })

    expect(readdirSync(destination).toSorted()).toEqual(["becomes-folder", "edited"])
    expect(readFileSync(join(destination, "edited"), "utf8")).toBe("two")
    expect(readFileSync(join(destination, "becomes-folder/inside"), "utf8")).toBe("nested")
  })

  it("copies a file again when it changed after the trusted time, even if it looks the same", async () => {
    const { source, destination } = folders()
    const path = join(source, "same-size")
    writeFileSync(path, "aaa")
    utimesSync(path, 1_700_000_000, 1_700_000_000)
    await copyTree({ source, destination })
    writeFileSync(path, "bbb")
    utimesSync(path, 1_700_000_000, 1_700_000_000)

    await copyTree({ source, destination, trustBefore: lstatSync(path).ctimeMs })

    expect(readFileSync(join(destination, "same-size"), "utf8")).toBe("bbb")
  })

  it("leaves files alone that have not changed", async () => {
    const { source, destination } = folders()
    writeFileSync(join(source, "steady"), "steady")
    await copyTree({ source, destination })
    const first = lstatSync(join(destination, "steady")).ino

    await copyTree({ source, destination, trustBefore: afterEverything })

    expect(lstatSync(join(destination, "steady")).ino).toBe(first)
  })

  it("copies and later replaces folders that are read-only", async () => {
    const { source, destination } = folders()
    const locked = join(source, "locked")
    mkdirSync(locked)
    writeFileSync(join(locked, "module"), "v1")
    chmodSync(locked, 0o555)
    onTestFinished(() => {
      chmodSync(locked, 0o755)
      chmodSync(join(destination, "locked"), 0o755)
    })
    await copyTree({ source, destination })
    await copyTree({ source, destination })

    expect(lstatSync(join(destination, "locked")).mode & 0o777).toBe(0o555)
    expect(readFileSync(join(destination, "locked/module"), "utf8")).toBe("v1")
  })

  it("stops when it is cancelled", async () => {
    const { source, destination } = folders()
    writeFileSync(join(source, "file"), "x")

    await expect(
      copyTree({ source, destination }, { signal: AbortSignal.abort() })
    ).rejects.toThrow(/abort/i)
  })
})

describe("treeBytes", () => {
  it("counts linked files once", async () => {
    const { source } = folders()
    writeFileSync(join(source, "a"), "12345")
    linkSync(join(source, "a"), join(source, "b"))
    mkdirSync(join(source, "nested"))
    writeFileSync(join(source, "nested/c"), "678")

    expect(await treeBytes(source)).toBe(8)
  })
})
