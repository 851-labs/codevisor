import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Readable } from "node:stream"
import { buffer } from "node:stream/consumers"

import { FileError, MediaPreviewBusy } from "@codevisor/files"
import { describe, expect, it, onTestFinished } from "vitest"

import { connectedRunner, idleRuntime } from "./test-support.js"

const tempFolder = (): string => {
  const folder = mkdtempSync(join(tmpdir(), "codevisor-runner-files-"))
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

const runnerFiles = () => connectedRunner(idleRuntime).runner.files

describe("workspace files handled by the runner", () => {
  it("reads and writes files on the runner's machine", async () => {
    const files = runnerFiles()
    const folder = tempFolder()
    writeFileSync(join(folder, "notes.txt"), "0123456789")

    const range = await buffer(
      await files.readBytes(join(folder, "notes.txt"), { start: 3, end: 5 })
    )
    const placed = await files.receiveFile(
      join(folder, "notes.txt"),
      Readable.from([Buffer.from("uploaded")]),
      "keepBoth"
    )

    expect(range.toString()).toBe("345")
    expect(placed).toBe(join(folder, "notes 2.txt"))
    expect(readFileSync(placed, "utf8")).toBe("uploaded")
    expect(await files.pathInfo(placed)).toMatchObject({ kind: "file", size: 8 })
  })

  it("fails with the runner's own file errors, keeping their codes", async () => {
    const files = runnerFiles()
    const folder = tempFolder()
    writeFileSync(join(folder, "a.txt"), "a")
    writeFileSync(join(folder, "b.txt"), "b")

    const taken = await files
      .moveItem(join(folder, "a.txt"), join(folder, "b.txt"))
      .catch((cause: unknown) => cause)
    const missing = await files.pathInfo(join(folder, "gone")).catch((cause: unknown) => cause)

    expect(taken).toBeInstanceOf(FileError)
    expect(taken).toMatchObject({ code: "name_taken" })
    expect(missing).toMatchObject({ code: "ENOENT" })
  })

  it("brings a busy preview queue back as its own error", async () => {
    const { runner } = connectedRunner(idleRuntime, {
      files: {
        ...runnerFiles(),
        preview: () => Promise.reject(new MediaPreviewBusy("Media preview queue is full"))
      }
    })

    await expect(runner.files.preview("/a.png", "image/png", "v1")).rejects.toBeInstanceOf(
      MediaPreviewBusy
    )
  })
})
