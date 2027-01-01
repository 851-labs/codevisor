import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import { readFileSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Readable } from "node:stream"
import { buffer } from "node:stream/consumers"
import { describe, it } from "node:test"

import { all, file, folder, mode, nothing, startComparing } from "./same.mjs"

const { same, started } = startComparing()
const MEGABYTE = 1024 * 1024

const contentOf = async (stream) => (await buffer(await stream)).toString("hex")

const send = (body, conflict) => (files, root) =>
  files.receiveFile(join(root, "report.pdf"), body(), conflict)

const bytes = () => Readable.from([Buffer.from("new "), Buffer.from("bytes")])

const broken = () =>
  new Readable({
    read() {
      this.push("partial")
      this.destroy(Object.assign(new Error("The upload stopped"), { code: "ECUT", size: 7 }))
    }
  })

const digest = (content) => createHash("sha256").update(content).digest("hex")

describe("downloads", () => {
  it("send the same bytes", async () => {
    const digits = file("a", "0123456789")
    for (const range of [
      undefined,
      { start: 2, end: 4 },
      { start: 8, end: 90 },
      { start: 50, end: 60 },
      { start: 0, end: 0 }
    ]) {
      await same(digits, (files, root) => contentOf(files.readBytes(join(root, "a"), range)))
    }
    await same(file("empty", ""), (files, root) => contentOf(files.readBytes(join(root, "empty"))))
  })

  it("fail the same way", async () => {
    await same(nothing, (files, root) => contentOf(files.readBytes(join(root, "gone"))))
    await same(folder("a"), (files, root) => contentOf(files.readBytes(join(root, "a"))))
  })

  it("always say when they fail", async () => {
    const missing = join(started.base, "never")
    const attempts = Array.from({ length: 200 }, () =>
      contentOf(started.runner.files.readBytes(missing)).catch(({ code }) => code)
    )
    assert.deepEqual(new Set(await Promise.all(attempts)), new Set(["ENOENT"]))
  })

  it("carry large files whole", async () => {
    const content = randomBytes(20 * MEGABYTE + 17)
    const path = join(started.base, "large")
    writeFileSync(path, content)
    const received = await buffer(await started.runner.files.readBytes(path))
    assert.ok(received.equals(content))
  })

  it("stop when nobody reads them any more", async () => {
    const path = join(started.base, "abandoned")
    writeFileSync(path, Buffer.alloc(8 * MEGABYTE))
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const stream = await started.runner.files.readBytes(path)
      stream.once("data", () => stream.destroy())
      await new Promise((resolve) => stream.once("close", resolve))
    }
    assert.equal((await started.runner.files.pathInfo(path)).size, 8 * MEGABYTE)
  })
})

describe("uploads", () => {
  it("are placed the same way", async () => {
    for (const conflict of ["keepBoth", "replace"]) {
      await same(nothing, send(bytes, conflict))
      await same(file("report.pdf"), send(bytes, conflict))
      await same(all(file("report.pdf"), file("report 2.pdf")), send(bytes, conflict))
      await same(
        nothing,
        send(() => Readable.from([]), conflict)
      )
    }
  })

  it("leave nothing behind when they fail", async () => {
    for (const conflict of ["keepBoth", "replace"]) {
      await same(nothing, send(broken, conflict))
      await same(folder("report.pdf/inside"), send(bytes, conflict))
    }
    await same(all(folder("locked"), mode("locked", 0o500)), (files, root) =>
      files
        .receiveFile(join(root, "locked/a"), bytes(), "replace")
        .catch(({ code, name }) => ({ code, name }))
        .finally(() => {
          if (process.platform === "win32") mode("locked", 0o700)(root)
        })
    )
  })

  it("carry large files whole", async () => {
    const chunks = Array.from({ length: 24 }, () => randomBytes(MEGABYTE - 3))
    const target = join(started.base, "uploaded")
    await started.runner.files.receiveFile(target, Readable.from(chunks), "replace")
    assert.equal(digest(readFileSync(target)), digest(Buffer.concat(chunks)))
  })
})

describe("archives", () => {
  it("hold the folder", async () => {
    const root = join(started.base, "archived")
    all(
      () => folder("archived/project/deep")(started.base),
      () => file("project/deep/a.txt", "hello")(root)
    )()
    const tar = await buffer(await started.runner.files.archiveItem(join(root, "project")))
    writeFileSync(join(root, "project.tar"), tar)
    const listed = execFileSync("tar", ["-t", "-f", join(root, "project.tar")]).toString()
    assert.match(listed, /^\.\/project\/deep\/a\.txt$/m)
    assert.ok(statSync(join(root, "project.tar")).size > 0)
  })

  it("fail for a missing folder and stop when nobody reads them", async () => {
    await same(nothing, (files, root) => files.archiveItem(join(root, "gone")))
    writeFileSync(join(started.base, "big.bin"), Buffer.alloc(16 * MEGABYTE, 1))
    const stream = await started.runner.files.archiveItem(join(started.base, "big.bin"))
    stream.once("data", () => stream.destroy())
    await new Promise((resolve) => stream.once("close", resolve))
  })
})
