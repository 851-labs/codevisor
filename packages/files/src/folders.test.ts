import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it, onTestFinished } from "vitest"

import { FileError } from "./file-error.js"
import {
  deleteItem,
  homeDirectory,
  listFolders,
  makeFolder,
  moveItem,
  pathInfo
} from "./folders.js"
import { readTextWindow } from "./text-window.js"

const tempRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), "codevisor-folders-"))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  return root
}

const failureOf = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => expect.unreachable("expected the call to fail"),
    (cause: unknown) => cause
  )

describe("folders on this machine", () => {
  it("lists folders, marking repositories and hiding dotfolders unless asked", async () => {
    const root = tempRoot()
    mkdirSync(join(root, "beta"))
    mkdirSync(join(root, "Alpha", ".git"), { recursive: true })
    mkdirSync(join(root, ".hidden"))
    writeFileSync(join(root, "file.txt"), "not a folder")

    expect(await listFolders(root, false)).toEqual([
      { name: "Alpha", path: join(root, "Alpha"), isGitRepo: true },
      { name: "beta", path: join(root, "beta"), isGitRepo: false }
    ])
    expect((await listFolders(root, true)).map((entry) => entry.name)).toEqual([
      ".hidden",
      "Alpha",
      "beta"
    ])
    expect(await failureOf(listFolders(join(root, "missing"), false))).toMatchObject({
      code: "ENOENT"
    })
  })

  it("makes folders, keeping both when one already has the name", async () => {
    const root = tempRoot()

    expect(await makeFolder(join(root, "a", "b"), false)).toBe(join(root, "a", "b"))
    expect(await makeFolder(join(root, "a", "b"), false)).toBe(join(root, "a", "b"))
    expect(await makeFolder(join(root, "a", "b"), true)).toBe(join(root, "a", "b 2"))
    expect(readdirSync(join(root, "a")).toSorted()).toEqual(["b", "b 2"])
  })

  it("moves an item unless something else already has its new name", async () => {
    const root = tempRoot()
    writeFileSync(join(root, "one.txt"), "1")
    writeFileSync(join(root, "two.txt"), "2")

    expect(await moveItem(join(root, "one.txt"), join(root, "renamed.txt"))).toBe(
      join(root, "renamed.txt")
    )
    const taken = await failureOf(moveItem(join(root, "renamed.txt"), join(root, "two.txt")))

    expect(taken).toBeInstanceOf(FileError)
    expect(taken).toMatchObject({ code: "name_taken" })
    expect(readdirSync(root).toSorted()).toEqual(["renamed.txt", "two.txt"])
  })

  it("deletes items, treating one that's already gone as deleted", async () => {
    const root = tempRoot()
    mkdirSync(join(root, "folder", "nested"), { recursive: true })

    await deleteItem(join(root, "folder"))
    await deleteItem(join(root, "folder"))

    expect(readdirSync(root)).toEqual([])
  })

  it("describes paths and the machine's home", async () => {
    const root = tempRoot()
    writeFileSync(join(root, "file.txt"), "12345")

    expect(await pathInfo(join(root, "file.txt"))).toMatchObject({ kind: "file", size: 5 })
    expect(await pathInfo(root)).toMatchObject({ kind: "folder" })
    expect(await pathInfo("/dev/null")).toMatchObject({ kind: "other" })
    expect(await homeDirectory()).toBe(homedir())
  })

  it("reads a numbered window of a text file and refuses binary files", async () => {
    const root = tempRoot()
    writeFileSync(join(root, "lines.txt"), "one\ntwo\nthree\n")
    writeFileSync(join(root, "binary.bin"), Buffer.from([1, 0, 2]))

    expect(await readTextWindow(join(root, "lines.txt"), 2, 1)).toEqual({
      path: join(root, "lines.txt"),
      content: "2\ttwo",
      startLine: 2,
      endLine: 2,
      totalLines: 3
    })
    expect(await readTextWindow(join(root, "lines.txt"), 9, 5)).toMatchObject({
      content: "",
      startLine: 4,
      endLine: 3
    })
    expect(await failureOf(readTextWindow(join(root, "binary.bin"), 1, 10))).toMatchObject({
      code: "binary_file"
    })
  })
})
