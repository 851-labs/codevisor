import * as fs from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { documentEntries, readDocument, saveDocument } from "./documents.js"

vi.mock("node:fs", async (original) => {
  const actual = await original<typeof fs>()
  return {
    ...actual,
    fsyncSync: vi.fn(actual.fsyncSync),
    closeSync: vi.fn(actual.closeSync),
    realpathSync: vi.fn(actual.realpathSync),
    statSync: vi.fn(actual.statSync)
  }
})

let root: string
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "codevisor-document-boundaries-")))
})
afterEach(() => {
  vi.resetAllMocks()
  fs.rmSync(root, { recursive: true, force: true })
})

const create = (content: string | Buffer = "original") => {
  const path = join(root, "file.txt")
  fs.writeFileSync(path, content)
  return path
}

it("refuses a folder and reads a file with its revision", async () => {
  const path = create()

  await expect(readDocument(root)).rejects.toMatchObject({ code: "not_a_file" })
  expect(await readDocument(path)).toMatchObject({ path, content: "original", reason: null })
})

it.each(["\0", "x".repeat(4 * 1024 * 1024 + 1)])(
  "rejects unsupported save contents %#",
  async (content) => {
    const path = create()
    await expect(saveDocument(path, content, "v")).rejects.toMatchObject({
      code: "file_too_large"
    })
    expect(fs.readFileSync(path, "utf8")).toBe("original")
  }
)

it("marks invalid UTF-8, oversized files, and hard-linked files as uneditable", async () => {
  const path = create(Buffer.from([255]))
  expect(await readDocument(path)).toMatchObject({ content: null, writable: false })
  fs.writeFileSync(path, "x".repeat(4 * 1024 * 1024 + 1))
  expect(await readDocument(path)).toMatchObject({
    content: null,
    writable: false,
    reason: expect.stringContaining("too large")
  })
  fs.writeFileSync(path, "linked")
  fs.linkSync(path, join(root, "alias.txt"))
  const loaded = await readDocument(path)
  expect(loaded).toMatchObject({
    content: "linked",
    writable: false,
    reason: "This file is read-only."
  })
  await expect(saveDocument(path, "edit", loaded.version)).rejects.toMatchObject({
    code: "permission_denied"
  })
})

it("refuses a save over a version that changed on the machine", async () => {
  const path = create()

  await expect(saveDocument(path, "my edit", "stale")).rejects.toMatchObject({
    code: "file_conflict",
    message: expect.stringContaining("changed on the machine")
  })
})

it("detects an external edit during a save and removes the temporary file", async () => {
  const path = create()
  const loaded = await readDocument(path)
  vi.mocked(fs.fsyncSync).mockImplementationOnce(() => fs.writeFileSync(path, "external edit"))
  await expect(saveDocument(path, "my edit", loaded.version)).rejects.toMatchObject({
    code: "file_conflict",
    message: expect.stringContaining("while saving")
  })
  expect(fs.readFileSync(path, "utf8")).toBe("external edit")
  expect(fs.readdirSync(root)).toEqual(["file.txt"])
})

it("closes the descriptor and removes temporary data after a failed disk write", async () => {
  const path = create()
  const loaded = await readDocument(path)
  const failure = Object.assign(new Error("disk full"), { code: "ENOSPC" })
  vi.mocked(fs.fsyncSync).mockImplementationOnce(() => {
    throw failure
  })
  await expect(saveDocument(path, "my edit", loaded.version)).rejects.toBe(failure)
  expect(fs.closeSync).toHaveBeenCalledWith(vi.mocked(fs.fsyncSync).mock.calls[0]![0])
  expect(fs.readdirSync(root)).toEqual(["file.txt"])
  expect(fs.readFileSync(path, "utf8")).toBe("original")
})

it("lists hidden entries and directories while skipping dangling and nonregular files", async () => {
  create()
  fs.mkdirSync(join(root, "folder"))
  fs.writeFileSync(join(root, ".hidden"), "hidden")
  fs.symlinkSync(join(root, "missing"), join(root, "broken"))
  const listed = await documentEntries(root, true)
  expect(listed.map((entry) => entry.name)).toEqual(["folder", ".hidden", "file.txt"])
  expect(listed[0]?.isDirectory).toBe(true)
  expect((await documentEntries(root, false)).map((entry) => entry.name)).toEqual([
    "folder",
    "file.txt"
  ])
  fs.rmSync(join(root, "folder"), { recursive: true })
  fs.rmSync(join(root, ".hidden"))
  fs.rmSync(join(root, "broken"))
  vi.mocked(fs.statSync).mockReturnValueOnce(
    Object.assign(fs.statSync(root), { isDirectory: () => false, isFile: () => false })
  )
  expect(await documentEntries(root, false)).toEqual([])
})
