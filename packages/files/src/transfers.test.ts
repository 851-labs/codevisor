import { execFile } from "node:child_process"
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Readable } from "node:stream"
import { buffer } from "node:stream/consumers"
import { promisify } from "node:util"

import { describe, expect, it, onTestFinished } from "vitest"

import { archiveItem, readBytes, receiveFile } from "./transfers.js"

const run = promisify(execFile)

const tempRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), "codevisor-transfers-"))
  onTestFinished(() => {
    chmodSync(root, 0o700)
    rmSync(root, { recursive: true, force: true })
  })
  return root
}

const failureOf = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => expect.unreachable("expected the call to fail"),
    (cause: unknown) => cause
  )

const brokenBody = (): Readable =>
  new Readable({
    read() {
      this.push("partial")
      this.destroy(new Error("The upload stopped before it finished"))
    }
  })

describe("file transfers on this machine", () => {
  it("reads a whole file or just the asked-for bytes", async () => {
    const root = tempRoot()
    writeFileSync(join(root, "file.txt"), "0123456789")

    expect((await buffer(await readBytes(join(root, "file.txt")))).toString()).toBe("0123456789")
    expect(
      (await buffer(await readBytes(join(root, "file.txt"), { start: 2, end: 4 }))).toString()
    ).toBe("234")
  })

  it("places an upload next to an existing file or over it", async () => {
    const root = tempRoot()
    writeFileSync(join(root, "report.pdf"), "old")

    const kept = await receiveFile(join(root, "report.pdf"), Readable.from(["new"]), "keepBoth")
    const replaced = await receiveFile(
      join(root, "report.pdf"),
      Readable.from(["newer"]),
      "replace"
    )

    expect(kept).toBe(join(root, "report 2.pdf"))
    expect(replaced).toBe(join(root, "report.pdf"))
    expect(readFileSync(kept, "utf8")).toBe("new")
    expect(readFileSync(replaced, "utf8")).toBe("newer")
    expect(readdirSync(root).toSorted()).toEqual(["report 2.pdf", "report.pdf"])
  })

  it("leaves nothing behind when an upload breaks off or can't be placed", async () => {
    const root = tempRoot()
    mkdirSync(join(root, "taken"))
    writeFileSync(join(root, "taken", "inside.txt"), "kept")

    const broken = await failureOf(receiveFile(join(root, "file.txt"), brokenBody(), "keepBoth"))
    const blocked = await failureOf(
      receiveFile(join(root, "taken"), Readable.from(["bytes"]), "replace")
    )

    expect(broken).toMatchObject({ message: "The upload stopped before it finished" })
    expect(blocked).toHaveProperty("code")
    expect(readdirSync(root)).toEqual(["taken"])
  })

  it("refuses an upload into a folder it can't write", async () => {
    const root = tempRoot()
    chmodSync(root, 0o500)

    const refused = await failureOf(
      receiveFile(join(root, "file.txt"), Readable.from(["bytes"]), "replace")
    )

    expect(refused).toMatchObject({ code: "EACCES" })
  })

  it("archives a folder as tar and reports one that's missing", async () => {
    const root = tempRoot()
    mkdirSync(join(root, "project"))
    writeFileSync(join(root, "project", "readme.md"), "hello")

    const archive = await buffer(await archiveItem(join(root, "project")))
    writeFileSync(join(root, "project.tar"), archive)
    const { stdout } = await run("tar", ["-t", "-f", join(root, "project.tar")])

    expect(stdout.split("\n")).toContain("./project/readme.md")
    expect(await failureOf(archiveItem(join(root, "missing")))).toMatchObject({ code: "ENOENT" })
  })

  it("stops archiving when the reader goes away", async () => {
    const root = tempRoot()
    mkdirSync(join(root, "project"))
    writeFileSync(join(root, "project", "big.bin"), Buffer.alloc(8 * 1024 * 1024, 1))

    const archive = await archiveItem(join(root, "project"))
    const closed = new Promise((resolve) => archive.once("close", resolve))
    archive.destroy()

    await expect(closed).resolves.toBeUndefined()
  })
})
