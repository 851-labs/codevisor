import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { join } from "node:path"
import { describe, it } from "node:test"

import { all, file, folder, hardLink, link, mode, nothing, startComparing, timed } from "./same.mjs"

const { same, started } = startComparing()

const names = all(
  ...["beta", "Alpha/.git", ".hidden", "Émile", "eve", "file10", "file9", "_x", "日本"].map(folder),
  ...["b.txt", "a 10.txt", "a 9.txt", ".env", "Zed.md"].map((name) => file(name)),
  link("beta", "to-beta"),
  link("missing", "broken"),
  link("b.txt", "to-b.txt")
)

const read = (name) => (files, root) => files.readDocument(join(root, name))

const save = (content, version) => async (files, root) => {
  const loaded = await files.readDocument(join(root, "a.txt"))
  return files.saveDocument(join(root, "a.txt"), content, version ?? loaded.version)
}

const window = (offset, limit) => (files, root) =>
  files.readTextWindow(join(root, "a"), offset, limit)

describe("folders", () => {
  it("are listed alike", async () => {
    for (const hidden of [false, true]) {
      const { value } = await same(names, (files, root) => files.listFolders(root, hidden))
      assert.ok(value.length > 5)
      await same(names, (files, root) => files.documentEntries(root, hidden))
    }
    await same(nothing, (files, root) => files.listFolders(join(root, "gone"), false))
    await same(file("plain"), (files, root) => files.documentEntries(join(root, "plain"), false))
  })

  it("are made alike", async () => {
    for (const keepBoth of [false, true]) {
      await same(nothing, (files, root) => files.makeFolder(join(root, "a/b/c"), keepBoth))
      await same(folder("a.b"), (files, root) => files.makeFolder(join(root, "a.b"), keepBoth))
      await same(all(folder("a"), folder("a 2")), (files, root) =>
        files.makeFolder(join(root, "a"), keepBoth)
      )
      await same(file("a"), (files, root) => files.makeFolder(join(root, "a"), keepBoth))
      await same(file("a"), (files, root) => files.makeFolder(join(root, "a/b"), keepBoth))
    }
  })
})

describe("items", () => {
  it("are described alike", async () => {
    await same(all(file("a.txt", "12345"), timed("a.txt")), (files, root) =>
      files.pathInfo(join(root, "a.txt"))
    )
    await same(nothing, (files) => files.pathInfo("/dev/null").then(({ kind }) => kind))
    await same(nothing, (files, root) => files.pathInfo(join(root, "gone")))
    await same(file("a"), (files, root) => files.pathInfo(join(root, "a/b")))
    await same(nothing, (files) => files.homeDirectory())
  })

  it("move and disappear alike", async () => {
    const two = all(file("one"), file("two"), folder("full/inside"))
    await same(two, (files, root) => files.moveItem(join(root, "one"), join(root, "three")))
    await same(two, (files, root) => files.moveItem(join(root, "one"), join(root, "two")))
    await same(two, (files, root) => files.moveItem(join(root, "one"), join(root, "one")))
    await same(two, (files, root) => files.moveItem(join(root, "gone"), join(root, "three")))
    await same(two, (files, root) => files.moveItem(join(root, "one"), join(root, "no/where")))
    await same(two, (files, root) => files.deleteItem(join(root, "full")))
    await same(two, (files, root) => files.deleteItem(join(root, "gone")))
    await same(all(two, link("full", "link")), (files, root) =>
      files.deleteItem(join(root, "link"))
    )
  })
})

describe("documents", () => {
  it("are read alike", async () => {
    await same(file("a.txt", "héllo\n"), read("a.txt"))
    await same(file("a.txt", "\ufeffmarked"), read("a.txt"))
    await same(file("a.bin", Buffer.from([1, 0, 2])), read("a.bin"))
    await same(file("a.bin", Buffer.from([255])), read("a.bin"))
    await same(file("empty", ""), read("empty"))
    await same(all(file("big", "x".repeat(4 * 1024 * 1024 + 1)), timed("big")), read("big"))
    await same(all(file("a"), hardLink("a", "b")), read("a"))
    await same(all(file("a"), link("a", "b")), read("b"))
    await same(all(file("a"), mode("a", 0o444)), read("a"))
    await same(folder("a"), read("a"))
    await same(nothing, read("gone"))
    await same(link("missing", "broken"), read("broken"))
  })

  it("are saved alike", async () => {
    await same(file("a.txt"), save("naïve ✓"))
    await same(file("a.txt"), save("lone \ud800 surrogate"))
    await same(all(file("a.txt"), mode("a.txt", 0o755)), save("run"))
    await same(file("a.txt"), save("mine", "stale"))
    await same(file("a.txt"), save("\0"))
    await same(file("a.txt"), save("x".repeat(4 * 1024 * 1024 + 1)))
    await same(all(file("a.txt"), hardLink("a.txt", "b")), save("edit"))
  })

  it("are created alike", async () => {
    await same(nothing, (files, root) => files.createDocument(join(root, "new.txt"), "hi"))
    await same(file("new.txt"), (files, root) => files.createDocument(join(root, "new.txt"), "hi"))
    await same(nothing, (files, root) => files.createDocument(join(root, "no/new.txt"), "hi"))
  })
})

describe("text windows", () => {
  it("are cut alike", async () => {
    for (const content of ["one\ntwo\nthree\n", "one\r\ntwo", "", "\n\n"]) {
      await same(file("a", content), window(1, 10))
      await same(file("a", content), window(2, 1))
      await same(file("a", content), window(9, 5))
    }
    await same(file("a", Buffer.from([65, 0, 66])), window(1, 5))
    await same(file("a", Buffer.from([65, 0xe2, 0x82, 10, 0xff, 66])), window(1, 5))
    await same(folder("a"), window(1, 5))
    await same(nothing, window(1, 5))
  })
})

describe("search", () => {
  const tree = all(
    folder("Configuration/.local"),
    folder("node_modules/deep"),
    file("Configuration/settings.json"),
    file("Configuration/.local/settings.json"),
    file(".settings.json"),
    link("Configuration", "cycle"),
    link("missing", "settings-broken"),
    link("Configuration/settings.json", "settings-link")
  )

  it("finds the same files", async () => {
    for (const query of ["SETTINGS", "configuration/.local/s", "nothing", "cycle", " ", ""]) {
      await same(tree, (files, root) => files.searchFiles(root, query))
    }
    await same(tree, (files, root) => files.searchFiles(join(root, "gone"), "x"))
  })

  it("leaves out Git's own folder and what it ignores", async () => {
    const repository = all(
      (root) => execFileSync("git", ["init", "-q"], { cwd: root }),
      folder("output/deep"),
      folder("inner"),
      file(".git/hook-sample"),
      file(".gitignore", "output/\n*.hook\n!keep.hook\n"),
      file("output/deep/hook"),
      file("tracked.hook"),
      file("keep.hook"),
      file("ignored.hook"),
      file("inner/ignored.hook"),
      file("inner/hook.txt"),
      (root) => execFileSync("git", ["add", "-f", "tracked.hook"], { cwd: root })
    )
    const expected = { "": ["hook.txt", "keep.hook", "tracked.hook"], inner: ["hook.txt"] }
    for (const [inside, found] of Object.entries(expected)) {
      const { value } = await same(repository, (files, root) =>
        files.searchFiles(join(root, inside), "hook")
      )
      assert.deepEqual(
        value.entries.map(({ name }) => name),
        found
      )
    }
  })

  it("stops at its limits and when it's cancelled", async () => {
    const limited = await started.runner.files.searchFiles(started.base, "a", { maxResults: 1 })
    assert.deepEqual([limited.entries.length, limited.truncated], [1, true])
    assert.equal(
      (await started.runner.files.searchFiles(started.base, "zzz", { maxEntries: 1 })).truncated,
      true
    )

    const cancelled = new AbortController()
    const search = started.runner.files.searchFiles("/", "zzzz", {
      signal: cancelled.signal,
      maxEntries: 1e9
    })
    setTimeout(() => cancelled.abort(), 50)
    await assert.rejects(search, { name: "AbortError" })
  })
})

it("answers many requests at once", async () => {
  const answers = await Promise.all(
    Array.from({ length: 2000 }, () => started.runner.files.pathInfo(started.base))
  )
  assert.ok(answers.every(({ kind }) => kind === "folder"))
})
