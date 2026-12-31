import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import * as fs from "node:fs"
import { join } from "node:path"
import { buffer } from "node:stream/consumers"
import { describe, it } from "node:test"

import { all, file, folder, nothing, startComparing } from "./same.mjs"

const { same } = startComparing()
const MISSING = "f".repeat(40)
const TOO_LARGE = 50 * 1024 * 1024 + 1

const gitIn = (cwd, ...args) => {
  const identity = ["-c", "user.name=Test", "-c", "user.email=t@example.test"]
  const settings = ["-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main"]
  return execFileSync("git", [...identity, ...settings, ...args], { cwd, encoding: "utf8" }).trim()
}

const project = all(folder("work"), (root) => {
  const work = join(root, "work")
  gitIn(work, "init", "-q")
  file("kept.txt", "from git\n")(work)
  file(".gitignore", "ignored\n")(work)
  gitIn(work, "add", "--all")
  gitIn(work, "commit", "-q", "-m", "first")
  all(file("draft 'quoted'.txt"), file("héllo.txt"), file("ignored"), file(".DS_Store"))(work)
})

const repoIn = (root) => ({ gitDir: join(root, "snapshots/git"), workTree: join(root, "work") })

const snapshot = async (files, root, parent) => {
  await files.ensureSnapshotRepo(repoIn(root))
  const taken = await files.takeSnapshot(repoIn(root))
  const commit = await files.commitSnapshot(repoIn(root), taken.tree, parent)
  return { ...taken, commit }
}

const packed = async (files, root, range) => buffer(await files.packSince(repoIn(root), range))

const large = (name) => (root) => {
  fs.writeFileSync(join(root, "work", name), "")
  fs.truncateSync(join(root, "work", name), TOO_LARGE)
}

const found = (path) => (files, root) => files.sourceCheckout(join(root, path))

const copyTo = async (files, root, { id = "mirror/1", name = "Hello, World!", head } = {}) => {
  const mirrors = join(root, "mirrors")
  const { commit } = await snapshot(files, root)
  const source = await files.sourceCheckout(join(root, "work"))
  await files.shareSourceObjects(repoIn(root), source.objects)
  const pack = await packed(files, root, { commit, head: source.head.commit })
  const prepared = await files.prepareMirror(mirrors, id, name, "machine-a")
  const half = Math.floor(pack.length / 2)
  await files.writeMirror(mirrors, id, 0, pack.subarray(0, half))
  await files.writeMirror(mirrors, id, half, pack.subarray(half))
  const applied = await files.applyMirror(mirrors, id, commit, head ?? source.head)
  return { prepared, applied, mirrors, id, commit, source }
}

const prepare = (files, root) => files.prepareMirror(root, "one", "", "me")

describe("snapshots", { concurrency: true }, () => {
  it("are the same commits", async () => {
    const { value } = await same(project, async (files, root) => {
      const first = await snapshot(files, root)
      fs.writeFileSync(join(root, "work/later.txt"), "later")
      const second = await snapshot(files, root, first.commit)
      const repo = repoIn(root)
      const counts = [
        await files.changedFileCount(repo, undefined, second.commit),
        await files.changedFileCount(repo, first.commit, second.commit),
        await files.hasCommit(repo, second.commit),
        await files.hasCommit(repo, MISSING)
      ]
      return { first, second, counts }
    })
    assert.deepEqual(value.counts, [5, 1, true, false])
  })

  it("leave out files that are too large", async () => {
    const odd = process.platform === "win32" ? "odd [1]!# \u00e9.bin" : "odd *?[1]!#\\ é.bin"
    const { value } = await same(
      all(project, large("large.bin"), large(odd)),
      async (files, root) => {
        const first = await snapshot(files, root)
        return [first, await snapshot(files, root, first.commit)]
      }
    )
    assert.deepEqual(value[1].skipped.toSorted(), ["large.bin", odd].toSorted())
  })

  it("fail the same way", async () => {
    await same(project, (files, root) => files.takeSnapshot(repoIn(root)))
    await same(project, async (files, root) => {
      await files.ensureSnapshotRepo(repoIn(root))
      return files.commitSnapshot(repoIn(root), MISSING, undefined)
    })
    await same(project, async (files, root) => {
      await files.ensureSnapshotRepo(repoIn(root))
      return files.changedFileCount(repoIn(root), undefined, MISSING)
    })
    await same(project, async (files, root) => {
      await files.ensureSnapshotRepo(repoIn(root))
      return packed(files, root, { commit: MISSING })
    })
  })
})

describe("source checkouts", { concurrency: true }, () => {
  it("are found alike", async () => {
    await same(project, found("work"))
    await same(all(project, folder("work/inner")), found("work/inner"))
    await same(folder("plain"), found("plain"))
    await same(nothing, found("gone"))
    await same(
      all(project, (root) => gitIn(join(root, "work"), "checkout", "-q", "--detach")),
      found("work")
    )
    await same(
      all(folder("empty"), (root) => gitIn(join(root, "empty"), "init", "-q")),
      found("empty")
    )
    await same(
      all(project, (root) => gitIn(join(root, "work"), "worktree", "add", "-q", "../linked")),
      found("linked")
    )
  })

  it("share their objects alike", async () => {
    await same(project, async (files, root) => {
      await files.ensureSnapshotRepo(repoIn(root))
      const checkout = await files.sourceCheckout(join(root, "work"))
      await files.shareSourceObjects(repoIn(root), checkout.objects)
      await files.shareSourceObjects(repoIn(root), checkout.objects)
      return snapshot(files, root)
    })
  })
})

describe("mirrors", { concurrency: true }, () => {
  it("end up with the same files", async () => {
    const { value } = await same(project, async (files, root) => {
      const { prepared, applied, mirrors } = await copyTo(files, root)
      const again = await files.prepareMirror(mirrors, "mirror/1", "Renamed", "machine-b")
      const status = gitIn(applied.path, "status", "--short")
      return { prepared, applied, again, status, owned: await files.ownedMirrors(mirrors) }
    })
    assert.deepEqual(value.owned, [{ mirrorId: "mirror/1", owner: "machine-b" }])
    assert.match(value.status, /draft/)
  })

  it("follow the source's branch alike", async () => {
    await same(project, async (files, root) => {
      const { applied, mirrors, id, commit, source } = await copyTo(files, root)
      const heads = [
        { commit: source.head.commit, branch: "feature/one" },
        { commit: source.head.commit, branch: "not..valid" },
        { commit: source.head.commit, branch: "sync" },
        { commit: source.head.commit },
        undefined
      ]
      const seen = []
      for (const head of heads) {
        const result = await files.applyMirror(mirrors, id, commit, head)
        const refs = gitIn(applied.path, "for-each-ref", "--format=%(refname) %(objectname)")
        seen.push([
          result,
          refs,
          fs.readFileSync(join(mirrors, ".store/mirror-1/git/HEAD"), "utf8")
        ])
      }
      return seen
    })
  })

  it("disappear alike", async () => {
    await same(project, async (files, root) => {
      const { mirrors, id } = await copyTo(files, root)
      await files.removeMirror(mirrors, id)
      await files.removeMirror(mirrors, "never there")
      return files.ownedMirrors(mirrors)
    })
    await same(nothing, (files, root) => files.ownedMirrors(join(root, "none")))
  })

  it("fail the same way", async () => {
    await same(nothing, (files, root) => files.applyMirror(root, "one", MISSING))
    await same(nothing, async (files, root) => {
      await prepare(files, root)
      return files.writeMirror(root, "one", 5, Buffer.from("late"))
    })
    await same(nothing, async (files, root) => {
      await prepare(files, root)
      await files.writeMirror(root, "one", 0, Buffer.from("this isn't a pack at all"))
      return files.applyMirror(root, "one", MISSING)
    })
    await same(nothing, async (files, root) => {
      await prepare(files, root)
      return files.applyMirror(root, "one", MISSING)
    })
  })
})

it("many snapshots at once stay apart", async () => {
  const { value } = await same(
    (root) => {
      for (let at = 0; at < 12; at += 1) {
        fs.mkdirSync(join(root, `${at}`))
        project(join(root, `${at}`))
      }
    },
    (files, root) =>
      Promise.all(Array.from({ length: 12 }, (_, at) => snapshot(files, join(root, `${at}`))))
  )
  assert.equal(new Set(value.map(({ commit }) => commit)).size, 1)
})
