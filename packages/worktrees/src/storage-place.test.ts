import { execFileSync } from "node:child_process"
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { makeGitRepo, testTempDir } from "./git-test-support.js"
import { pointGitLinksAt } from "./storage-git-links.js"
import {
  incomingFolder,
  isFreeForStorage,
  leaveReturnLink,
  prepareIncoming,
  previousFolder,
  recoverStorage,
  storagePlace,
  switchStorage
} from "./storage-place.js"

const machine = () => {
  const folder = realpathSync(testTempDir(join(tmpdir(), "codevisor-storage-")))
  const root = join(folder, "home/codevisor")
  const disk = join(folder, "disk/codevisor")
  mkdirSync(root, { recursive: true })
  mkdirSync(join(folder, "disk"))
  writeFileSync(join(root, "file"), "content")
  return { root, disk }
}

const stage = (destination: string, contents = "content"): void => {
  mkdirSync(incomingFolder(destination), { recursive: true })
  writeFileSync(join(incomingFolder(destination), "file"), contents)
}

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim()

describe("switchStorage", () => {
  it("moves the files and keeps the original path working", async () => {
    const { root, disk } = machine()
    stage(disk)

    const previous = previousFolder(root)
    await switchStorage({ root, destination: disk })
    await leaveReturnLink(previous, root)

    expect(storagePlace(root)).toEqual({ folder: disk, linked: true, connected: true })
    expect(readFileSync(join(root, "file"), "utf8")).toBe("content")
    expect(existsSync(previous)).toBe(false)
  })

  it("moves back home and leaves a link behind on the disk", async () => {
    const { root, disk } = machine()
    stage(disk)
    const original = previousFolder(root)
    await switchStorage({ root, destination: disk })
    await leaveReturnLink(original, root)
    stage(root, "newer")

    const previous = previousFolder(root)
    await switchStorage({ root, destination: root })
    await leaveReturnLink(previous, root)

    expect(lstatSync(root).isDirectory()).toBe(true)
    expect(readFileSync(join(root, "file"), "utf8")).toBe("newer")
    expect(readlinkSync(disk)).toBe(root)
    expect(await isFreeForStorage(disk, root)).toBe(true)
  })

  it("moves straight from one disk to another", async () => {
    const { root, disk } = machine()
    const otherDisk = join(disk, "../../other/codevisor")
    stage(disk)
    await switchStorage({ root, destination: disk })
    const previous = previousFolder(root)
    await prepareIncoming(otherDisk)
    stage(otherDisk, "from the other disk")

    await switchStorage({ root, destination: otherDisk })
    await leaveReturnLink(previous, root)

    expect(readlinkSync(root)).toBe(otherDisk)
    expect(readFileSync(join(root, "file"), "utf8")).toBe("from the other disk")
    expect(readFileSync(join(disk, "file"), "utf8")).toBe("from the other disk")
  })

  it("won't use a folder that holds something else", async () => {
    const { root, disk } = machine()
    mkdirSync(disk)

    expect(await isFreeForStorage(disk, root)).toBe(false)
  })
})

describe("storagePlace", () => {
  it("reports an unplugged disk", async () => {
    const { root, disk } = machine()
    stage(disk)
    await switchStorage({ root, destination: disk })
    rmSync(disk, { recursive: true })

    expect(storagePlace(root)).toEqual({ folder: disk, linked: true, connected: false })
  })
})

describe("recoverStorage", () => {
  it("puts the files back when the switch away stopped halfway", async () => {
    const { root } = machine()
    renameSync(root, `${root}.moved`)

    await recoverStorage(root)

    expect(readFileSync(join(root, "file"), "utf8")).toBe("content")
  })

  it("finishes a switch home that stopped halfway", async () => {
    const { root } = machine()
    rmSync(root, { recursive: true })
    stage(root)

    await recoverStorage(root)

    expect(readFileSync(join(root, "file"), "utf8")).toBe("content")
  })

  it("takes back a copy that was put in place but never switched to", async () => {
    const { root, disk } = machine()
    stage(disk)
    renameSync(incomingFolder(disk), disk)

    await recoverStorage(root, disk)

    expect(existsSync(disk)).toBe(false)
    expect(readFileSync(join(incomingFolder(disk), "file"), "utf8")).toBe("content")
  })
})

describe("pointGitLinksAt", () => {
  it("makes worktrees created on another disk follow the original path", async () => {
    const { root, repo } = makeGitRepo()
    const real = realpathSync(root)
    const disk = join(real, "disk")
    const home = join(real, "home")
    mkdirSync(join(disk, "worktrees.noindex/project"), { recursive: true })
    renameSync(repo, join(disk, "repo"))
    const checkout = join(disk, "worktrees.noindex/project/curry")
    git(join(disk, "repo"), "worktree", "add", "-b", "curry", checkout)

    await pointGitLinksAt(disk, home)
    renameSync(disk, home)

    const moved = join(home, "worktrees.noindex/project/curry")
    expect(git(moved, "branch", "--show-current")).toBe("curry")
    expect(git(join(home, "repo"), "worktree", "list")).toContain(moved)
  })
})
