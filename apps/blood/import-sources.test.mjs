import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  truncate,
  utimes,
  writeFile
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { describe, test } from "node:test"

import { importSources } from "./import-sources.mjs"
import { canImportFolders } from "./recycle.mjs"

async function fixture(t) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "blood-import-"))
  t.after(() => rm(root, { recursive: true, force: true }))

  async function folder(name) {
    const path = join(root, name)
    await mkdir(path, { recursive: true })
    return path
  }

  async function file(name, contents = "abc") {
    const path = join(root, name)
    await writeFile(path, contents)
    return path
  }

  return { root, folder, file, destination: await folder("target") }
}

async function rejectsStale(plan, index) {
  await assert.rejects(plan.verify(index))
  await assert.rejects(plan.open(index))
}

describe("Local import sources and folder limits", { skip: !canImportFolders }, () => {
  test("cancellation interrupts enumeration and every subsequent verification or open", async (t) => {
    const { destination, folder, file } = await fixture(t)
    const tree = await folder("tree")
    for (let index = 0; index < 40; index++) await file("tree/" + index)
    let checks = 0
    await assert.rejects(
      importSources([tree], destination, () => ++checks === 34),
      /cancelled/
    )
    assert.equal(checks, 34)
    let cancel = false
    const plan = await importSources([tree], destination, () => cancel)
    cancel = true
    await assert.rejects(plan.verify(0), /cancelled/)
    await assert.rejects(plan.open(2), /cancelled/)
    assert.deepEqual(await readdir(destination), [])
  })

  test("preorder preserves drop order, dotfiles, Unicode and empty folders without visiting omissions", async (t) => {
    const { folder, file, destination } = await fixture(t)
    const first = await file("z")
    const tree = await folder("tree")
    const dot = await file("tree/.env", "🐝")
    const nested = await folder("tree/a")
    const empty = await folder("tree/a/empty")
    const last = await file("tree/b🐝", "")
    await file("tree/.DS_Store")
    await file("tree/a/.git")
    const git = await folder("tree/.git")
    await symlink(destination, join(git, "ignored"))

    const plan = await importSources([first, tree], destination)
    assert.equal(plan.skipped, 2)
    assert.deepEqual(plan.entries, [
      { index: 0, parent: -1, path: first, name: "z", folder: false, size: 3 },
      { index: 1, parent: -1, path: tree, name: "tree", folder: true, size: 0 },
      { index: 2, parent: 1, path: dot, name: ".env", folder: false, size: 4 },
      { index: 3, parent: 1, path: nested, name: "a", folder: true, size: 0 },
      { index: 4, parent: 3, path: empty, name: "empty", folder: true, size: 0 },
      { index: 5, parent: 1, path: last, name: "b🐝", folder: false, size: 0 }
    ])
    for (const { index } of plan.entries) await plan.verify(index)
    const handle = await plan.open(2)
    try {
      assert.equal(await handle.readFile("utf8"), "🐝")
    } finally {
      await handle.close()
    }
    await assert.rejects(plan.open(1))
    assert.deepEqual(await readdir(destination), [])
  })

  test("explicit Git metadata counts as omitted even when it is the only selection", async (t) => {
    const { folder, file, destination } = await fixture(t)
    const git = await folder(".git")
    const head = await file(".git/HEAD")
    const finder = await file(".DS_Store")
    for (const path of [git, head]) {
      const plan = await importSources([path, finder], destination)
      assert.equal(plan.skipped, 1)
      assert.deepEqual(plan.entries, [])
    }
  })

  test("a source below the destination and duplicate leaf names are safe for keepBoth", async (t) => {
    const { root, folder, file, destination } = await fixture(t)
    const local = await file("target/report", "original")
    await folder("external")
    const other = await file("external/report", "new")
    await symlink(join(root, "missing"), join(destination, "unrelated"))

    const plan = await importSources([local, other], destination)
    assert.deepEqual(
      plan.entries.map((entry) => entry.path),
      [local, other]
    )
    await file("target/report 2")
    await plan.verify(0)
    await plan.verify(1)
    assert.equal(await readFile(local, "utf8"), "original")
  })

  test("rejects invalid paths, stale roots and noncanonical or missing destinations", async (t) => {
    const { root, destination, file } = await fixture(t)
    const source = await file("file")
    const missing = join(root, "missing")
    for (const paths of [
      null,
      source,
      [],
      [undefined],
      ["file"],
      [source, missing],
      [root + "/./file"],
      ["/"]
    ])
      await assert.rejects(importSources(paths, destination))
    for (const target of [undefined, "target", missing, source, destination + "/.."])
      await assert.rejects(importSources([source], target))
  })

  test("rejects overlapping roots in either order, filesystem aliases and recursive destinations", async (t) => {
    const { root, destination, folder, file } = await fixture(t)
    const parent = await folder("source")
    const child = await folder("source/nested")
    const leaf = await file("source/nested/file")
    const alias = join(root, "alias")
    await link(leaf, alias)
    for (const paths of [
      [parent, parent],
      [leaf, alias],
      [parent, leaf],
      [child, parent],
      [alias, parent]
    ])
      await assert.rejects(importSources(paths, destination))
    for (const target of [parent, child]) await assert.rejects(importSources([parent], target))
  })

  test("rejects symlinks at either endpoint, in ancestors and inside a dropped folder", async (t) => {
    const { root, destination, folder, file } = await fixture(t)
    const parent = await folder("parent")
    const child = await folder("parent/child")
    const source = await file("parent/child/file")
    const alias = join(root, "alias")
    await symlink(parent, alias)
    await assert.rejects(importSources([alias], destination))
    await assert.rejects(importSources([join(alias, "child/file")], destination))
    await assert.rejects(importSources([source], alias))
    await assert.rejects(importSources([source], join(alias, "child")))
    const linkPath = join(child, "link")
    await symlink(source, linkPath)
    await assert.rejects(importSources([linkPath], destination))
    await assert.rejects(importSources([parent], destination))
  })

  test("special files fail without waiting for a writer", async (t) => {
    const { folder, destination } = await fixture(t)
    const tree = await folder("tree")
    const pipe = join(tree, "fifo")
    execFileSync("/usr/bin/mkfifo", [pipe])
    await assert.rejects(importSources([pipe], destination))
    await assert.rejects(importSources([tree], destination))
  })

  test("invalid indices never open files or verify", async (t) => {
    const { destination, file } = await fixture(t)
    const plan = await importSources([await file("source")], destination)
    for (const index of [-1, 1, 0.5, NaN, "0", null, undefined]) {
      await assert.rejects(plan.verify(index))
      await assert.rejects(plan.open(index))
    }
  })

  test("folder verification checks listed descendants even after a same-size edit", async (t) => {
    const { folder, file, destination } = await fixture(t)
    const tree = await folder("tree")
    await folder("tree/nested")
    const path = await file("tree/nested/file")
    await utimes(path, 100, 100)
    const plan = await importSources([tree], destination)
    await file("tree/nested/file", "xyz")
    await assert.rejects(plan.verify(0))
    await assert.rejects(plan.verify(1))
    await rejectsStale(plan, 2)
  })

  test("changes to an imported parent's listing invalidate descendants", async (t) => {
    const { folder, file, destination } = await fixture(t)
    const tree = await folder("tree")
    await folder("tree/nested")
    await file("tree/nested/file")
    const plan = await importSources([tree], destination)
    await file("tree/added")
    await assert.rejects(plan.verify(0))
    await rejectsStale(plan, 2)
  })

  test("a moved ancestor cannot be replaced by a symlink back to the same file", async (t) => {
    const { root, folder, file, destination } = await fixture(t)
    const parent = await folder("parent")
    const source = await file("parent/file")
    const plan = await importSources([source], destination)
    const moved = join(root, "moved")
    await rename(parent, moved)
    await symlink(moved, parent)
    await rejectsStale(plan, 0)
  })

  test("ancestor identity matters outside the selection even when the dropped folder is unchanged", async (t) => {
    const { root, folder, file, destination } = await fixture(t)
    const parent = await folder("parent")
    const tree = await folder("parent/inner/tree")
    await file("parent/inner/tree/file")
    const plan = await importSources([tree], destination)
    await rename(parent, join(root, "old"))
    await folder("parent")
    await rename(join(root, "old/inner"), join(parent, "inner"))
    await rejectsStale(plan, 1)
  })

  test("a returned handle stays on the original file while a replacement fails new opens", async (t) => {
    const { root, destination, file } = await fixture(t)
    const source = await file("source")
    const replacement = await file("replacement", "xyz")
    const plan = await importSources([source], destination)
    const handle = await plan.open(0)
    try {
      await rename(source, join(root, "moved"))
      await rename(replacement, source)
      await rejectsStale(plan, 0)
      assert.equal(await handle.readFile("utf8"), "abc")
    } finally {
      await handle.close()
    }
    const fresh = await importSources([source], destination)
    await rm(source)
    await symlink(join(root, "moved"), source)
    await rejectsStale(fresh, 0)
  })

  test("replacing the destination invalidates the preflight", async (t) => {
    const { folder, root, destination, file } = await fixture(t)
    const plan = await importSources([await file("source")], destination)
    await rename(destination, join(root, "old"))
    await folder("target")
    await rejectsStale(plan, 0)
  })

  test("a missing listed file invalidates both the folder and file", async (t) => {
    const { destination, file, folder } = await fixture(t)
    const tree = await folder("tree")
    const leaf = await file("tree/file")
    const plan = await importSources([tree], destination)
    await rm(leaf)
    await assert.rejects(plan.verify(0))
    await rejectsStale(plan, 1)
  })

  test("up to 64 dropped roots retain their order", async (t) => {
    const { destination, file } = await fixture(t)
    const paths = await Promise.all(Array.from({ length: 64 }, (_, index) => file(String(index))))
    const plan = await importSources(paths, destination)
    assert.deepEqual(
      plan.entries.map((entry) => entry.name),
      paths.map((path) => basename(path))
    )
    await assert.rejects(importSources([...paths, await file("extra")], destination), /64/)
  })

  test("the entry budget includes folders and spans all roots", async (t) => {
    const { destination, folder, file } = await fixture(t)
    const tree = await folder("tree")
    for (let start = 0; start < 2047; start += 64) {
      const count = Math.min(64, 2047 - start)
      await Promise.all(Array.from({ length: count }, (_, i) => file("tree/" + (start + i), "")))
    }
    await file("tree/.DS_Store")
    await folder("tree/.git")
    const plan = await importSources([tree], destination)
    assert.equal(plan.entries.length, 2048)
    assert.equal(plan.skipped, 1)
    await assert.rejects(importSources([tree, await file("extra")], destination), /entries/)
  })

  test("the dropped root is level one of 32", async (t) => {
    const { destination, folder } = await fixture(t)
    const tree = await folder("tree")
    const deepest = await folder("tree" + "/d".repeat(31))
    const plan = await importSources([tree], destination)
    assert.equal(plan.entries.at(-1).path, deepest)
    await mkdir(join(deepest, "extra"))
    await assert.rejects(importSources([tree], destination), /levels/)
  })

  test("sparse files enforce inclusive 500 MiB individual and 2 GiB aggregate limits", async (t) => {
    const { destination, file } = await fixture(t)
    const mib = 1024 * 1024
    const paths = []
    for (const size of [500, 500, 500, 500, 48]) {
      const path = await file(String(paths.length), "")
      await truncate(path, size * mib)
      paths.push(path)
    }
    const plan = await importSources(paths, destination)
    assert.equal(
      plan.entries.reduce((sum, entry) => sum + entry.size, 0),
      2 ** 31
    )
    await truncate(paths[4], 48 * mib + 1)
    await rejectsStale(plan, 4)
    await assert.rejects(importSources(paths, destination), /2 GiB/)
    await truncate(paths[0], 500 * mib + 1)
    await assert.rejects(importSources([paths[0]], destination), /500 MiB/)
  })
})
