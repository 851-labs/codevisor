import assert from "node:assert/strict"
import { constants } from "node:fs"
import { mkdir, mkdtemp, open, realpath, rename, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { canImportFolders, listImportFolder, recycle } from "./recycle.mjs"

const native = { skip: process.platform !== "darwin" || !canImportFolders }
const compare = (left, right) => Buffer.compare(left, right)

async function fixture(t) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "blood-folders-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, "source")
  await mkdir(path)
  const folder = await open(path, constants.O_RDONLY | constants.O_DIRECTORY)
  t.after(async () => {
    if (folder.fd !== -1) await folder.close()
  })
  return { root, path, folder }
}

test("an empty folder lists alongside an empty Trash request", native, async (t) => {
  const { folder } = await fixture(t)
  const [names, recycled] = await Promise.all([listImportFolder(folder.fd), recycle([])])
  assert.deepEqual(names, [])
  assert.equal(recycled, false)
})

test(
  "listing stays on the open folder across a symlink replacement and repeated reads",
  native,
  async (t) => {
    const { root, path, folder } = await fixture(t)
    const names = [".env", ".DS_Store", ".GiT", "\uFEFFnotes", "🐝", "line\nbreak"]
    for (const name of names) await writeFile(join(path, name), "")
    await rename(path, join(root, "moved"))
    await symlink(root, path)

    const expected = names.map((name) => Buffer.from(name)).toSorted(compare)
    for (let i = 0; i < 2; i++) {
      const bytes = await listImportFolder(folder.fd)
      assert.deepEqual(bytes.toSorted(compare), expected)
    }
    assert.ok((await folder.stat()).isDirectory())
  }
)

test(
  "listing rejects invalid, closed and non-directory descriptors without closing files",
  native,
  async (t) => {
    const { root, folder } = await fixture(t)
    const { fd } = folder
    for (const value of [undefined, null, String(fd), BigInt(fd), {}])
      await assert.rejects(listImportFolder(value), TypeError)
    for (const value of [-1, -2, NaN, Infinity, fd + 0.5, fd + 2 ** 32, 2 ** 31])
      await assert.rejects(listImportFolder(value), RangeError)

    const file = await open(join(root, "file"), "w+")
    try {
      await assert.rejects(listImportFolder(file.fd), /Cannot list folder/)
      assert.ok((await file.stat()).isFile())
    } finally {
      await file.close()
    }
    await folder.close()
    await assert.rejects(listImportFolder(fd), /Cannot list folder/)
  }
)

test(
  "native listing bounds ordinary entries while retaining Finder and Git metadata",
  native,
  async (t) => {
    const { path, folder } = await fixture(t)
    for (let start = 0; start < 2048; start += 64) {
      await Promise.all(
        Array.from({ length: 64 }, (_, i) => writeFile(join(path, String(start + i)), ""))
      )
    }
    await writeFile(join(path, ".DS_Store"), "")
    await mkdir(join(path, ".gIT"))
    assert.equal((await listImportFolder(folder.fd)).length, 2050)

    const extra = join(path, ".hidden")
    await writeFile(extra, "")
    await assert.rejects(listImportFolder(folder.fd), /too many entries/)
    await rm(extra)
    assert.equal((await listImportFolder(folder.fd)).length, 2050)
  }
)
