import { tmpdir } from "node:os"
import { Readable } from "node:stream"
import { setImmediate as nextTurn } from "node:timers/promises"

import { makeLocalFiles, type FileService } from "@codevisor/files"
import { describe, expect, it } from "vitest"

import { STREAM_WINDOW_BYTES } from "./byte-streams.js"
import { connectedRunner, idleRuntime } from "./test-support.js"

const chunkBytes = 64 * 1024

interface CountedSource {
  readonly stream: Readable
  readonly produced: () => number
  readonly destroyed: () => boolean
}

const countedSource = (totalBytes: number, failAt?: number): CountedSource => {
  let produced = 0
  const stream = new Readable({
    read() {
      if (failAt !== undefined && produced >= failAt) {
        this.destroy(Object.assign(new Error("Disk went away"), { code: "EIO" }))
        return
      }
      if (produced >= totalBytes) {
        this.push(null)
        return
      }
      const size = Math.min(chunkBytes, totalBytes - produced)
      produced += size
      this.push(Buffer.alloc(size, produced % 251))
    }
  })
  return { stream, produced: () => produced, destroyed: () => stream.destroyed }
}

const filesWith = (overrides: Partial<FileService>): FileService => ({
  ...makeLocalFiles({ previewCache: tmpdir() }),
  ...overrides
})

const runnerFiles = (overrides: Partial<FileService>) =>
  connectedRunner(idleRuntime, { files: filesWith(overrides) })

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) await nextTurn()
}

const byteCount = async (stream: Readable): Promise<number> => {
  let total = 0
  for await (const chunk of stream) total += Buffer.byteLength(chunk)
  return total
}

describe("bytes carried between the server and the runner", () => {
  it("reads a file's bytes on the runner only as fast as the server takes them", async () => {
    const source = countedSource(32 * 1024 * 1024)
    const { runner } = runnerFiles({ readBytes: () => Promise.resolve(source.stream) })

    const bytes = await runner.files.readBytes("/large.bin")
    bytes.pause()
    bytes.read(0)
    await settle()
    const producedWhileWaiting = source.produced()

    expect(producedWhileWaiting).toBeLessThanOrEqual(2 * STREAM_WINDOW_BYTES)
    expect(await byteCount(bytes)).toBe(32 * 1024 * 1024)
  })

  it("hands an upload's bytes to the runner as it reads them", async () => {
    const source = countedSource(8 * 1024 * 1024)
    let received = 0
    const { runner } = runnerFiles({
      receiveFile: async (target, body) => {
        received = await byteCount(body)
        return target
      }
    })

    const placed = await runner.files.receiveFile("/upload.bin", source.stream, "replace")

    expect(placed).toBe("/upload.bin")
    expect(received).toBe(8 * 1024 * 1024)
  })

  it("stops reading on the runner when the server stops listening", async () => {
    const source = countedSource(32 * 1024 * 1024)
    const { runner } = runnerFiles({ readBytes: () => Promise.resolve(source.stream) })

    const bytes = await runner.files.readBytes("/large.bin")
    bytes.once("data", () => bytes.destroy())
    await settle()

    expect(source.destroyed()).toBe(true)
    expect(source.produced()).toBeLessThan(32 * 1024 * 1024)
  })

  it("lets go of an upload the runner refused before reading it", async () => {
    const source = countedSource(8 * 1024 * 1024)
    const { runner } = runnerFiles({
      receiveFile: () =>
        Promise.reject(Object.assign(new Error("Permission denied"), { code: "EACCES" }))
    })

    const failure = await runner.files
      .receiveFile("/upload.bin", source.stream, "replace")
      .catch((cause: unknown) => cause)
    await settle()

    expect(failure).toMatchObject({ code: "EACCES" })
    expect(source.destroyed()).toBe(true)
    expect(source.produced()).toBeLessThanOrEqual(STREAM_WINDOW_BYTES)
  })

  it("fails the transfer with the runner's own error when its source breaks", async () => {
    const source = countedSource(8 * 1024 * 1024, 2 * 1024 * 1024)
    const { runner } = runnerFiles({ readBytes: () => Promise.resolve(source.stream) })

    const bytes = await runner.files.readBytes("/flaky.bin")

    await expect(byteCount(bytes)).rejects.toMatchObject({ code: "EIO", message: "Disk went away" })
  })

  it("fails transfers in both directions when the runner stops mid-transfer", async () => {
    const download = countedSource(32 * 1024 * 1024)
    const upload = countedSource(32 * 1024 * 1024)
    const { runner, runners } = runnerFiles({
      readBytes: () => Promise.resolve(download.stream),
      receiveFile: () => new Promise(() => undefined)
    })

    const bytes = await runner.files.readBytes("/large.bin")
    bytes.pause()
    bytes.read(0)
    const uploading = runner.files.receiveFile("/upload.bin", upload.stream, "replace")
    await settle()
    runners[0]?.stop()

    await expect(byteCount(bytes)).rejects.toThrow("The runner stopped before it answered")
    await expect(uploading).rejects.toThrow("The runner stopped before it answered")
    expect(download.destroyed()).toBe(true)
    expect(upload.destroyed()).toBe(true)
  })
})
