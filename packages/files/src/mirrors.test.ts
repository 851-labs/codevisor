import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buffer } from "node:stream/consumers"

import { describe, expect, it, onTestFinished } from "vitest"

import { makeLocalFiles } from "./files.js"
import { GitCommandError } from "./sync-git.js"

const tempRoot = (prefix: string): string => {
  const root = mkdtempSync(join(tmpdir(), prefix))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  return root
}

const gitIn = (cwd: string, ...args: string[]): string =>
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=t@example.test",
      "-c",
      "commit.gpgsign=false",
      ...args
    ],
    { cwd, encoding: "utf8" }
  ).trim()

const workspace = (): string => {
  const root = tempRoot("codevisor-mirror-source-")
  gitIn(root, "init", "-q", "-b", "main")
  writeFileSync(join(root, "committed.txt"), "from git\n")
  gitIn(root, "add", "committed.txt")
  gitIn(root, "commit", "-q", "-m", "first")
  writeFileSync(join(root, "draft.txt"), "not committed yet\n")
  return root
}

describe("copying a workspace to another machine", () => {
  it("packs a snapshot of the workspace and checks it out on the receiving side", async () => {
    const files = makeLocalFiles({ previewCache: tempRoot("codevisor-previews-") })
    const source = workspace()
    const repo = { gitDir: join(tempRoot("codevisor-snapshots-"), "git"), workTree: source }
    const receiving = tempRoot("codevisor-mirrors-")

    await files.ensureSnapshotRepo(repo)
    await files.ensureSnapshotRepo(repo)
    const checkout = await files.sourceCheckout(source)
    if (checkout === undefined) throw new Error("Expected a git checkout")
    await files.shareSourceObjects(repo, checkout.objects)
    const snapshot = await files.takeSnapshot(repo)
    const commit = await files.commitSnapshot(repo, snapshot.tree, undefined)
    const pack = await buffer(await files.packSince(repo, { commit, head: checkout.head.commit }))
    const prepared = await files.prepareMirror(receiving, "mirror-1", "Hello World", "machine-a")
    await files.writeMirror(receiving, "mirror-1", 0, pack)
    const applied = await files.applyMirror(receiving, "mirror-1", commit, checkout.head)

    expect(checkout.head).toMatchObject({ branch: "main" })
    expect(await files.hasCommit(repo, commit)).toBe(true)
    expect(await files.hasCommit(repo, "0".repeat(40))).toBe(false)
    expect(await files.changedFileCount(repo, undefined, commit)).toBe(2)
    expect(applied).toMatchObject({
      path: prepared.path,
      head: commit,
      sourceHead: checkout.head.commit
    })
    expect(readFileSync(join(applied.path, "draft.txt"), "utf8")).toBe("not committed yet\n")
    expect(readFileSync(join(applied.path, "committed.txt"), "utf8")).toBe("from git\n")
    expect(await files.ownedMirrors(receiving)).toEqual([
      { mirrorId: "mirror-1", owner: "machine-a" }
    ])

    await files.removeMirror(receiving, "mirror-1")

    expect(existsSync(applied.path)).toBe(false)
    expect(await files.ownedMirrors(receiving)).toEqual([])
  })

  it("fails the pack with git's own complaint when the snapshot is gone", async () => {
    const files = makeLocalFiles({ previewCache: tempRoot("codevisor-previews-") })
    const folder = tempRoot("codevisor-mirror-plain-")
    mkdirSync(join(folder, "work"))
    const repo = { gitDir: join(folder, "git"), workTree: join(folder, "work") }
    await files.ensureSnapshotRepo(repo)

    const failure = await buffer(await files.packSince(repo, { commit: "f".repeat(40) })).then(
      () => expect.unreachable("expected the pack to fail"),
      (cause: unknown) => cause
    )

    expect(failure).toBeInstanceOf(GitCommandError)
    expect(await files.sourceCheckout(join(folder, "work"))).toBeUndefined()
  })
})
