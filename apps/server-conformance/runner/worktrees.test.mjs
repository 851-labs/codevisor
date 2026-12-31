import assert from "node:assert/strict"
import * as fs from "node:fs"
import { join } from "node:path"
import { describe, it } from "node:test"

import { nodeCheckouts } from "./node-checkouts.mjs"
import { clone, commitAll, git, gitIn, inside, MISSING, repository } from "./repositories.mjs"
import { all, file, folder, nothing, startComparing } from "./same.mjs"

const { same } = startComparing("checkouts", nodeCheckouts)
const together = { concurrency: true }

const heard = () => {
  const lines = { stdout: [], stderr: [] }
  return { lines, listen: (stream, line) => lines[stream].push(line) }
}

const reasonOf = (work) =>
  work.then(
    (value) => value ?? "done",
    ({ name, message, operation }) => ({ name, message, operation })
  )

const paths = (root) => ({
  repo: join(root, "work"),
  trees: join(root, "trees"),
  tree: join(root, "trees/fig"),
  trash: join(root, "trees/.trash")
})

const add = async (checkouts, root, ...rest) => {
  const { repo, tree } = paths(root)
  const { lines, listen } = heard()
  await checkouts.addWorktree(repo, tree, "codevisor/fig", listen, ...rest)
  return lines
}

const stateOf = (tree) => ({
  status: gitIn(tree, "status", "--short", "--branch"),
  head: gitIn(tree, "log", "-1", "--format=%H %s"),
  files: fs.readdirSync(tree).toSorted()
})

describe("worktrees", together, () => {
  it("are added alike", async () => {
    await same(repository("work"), (checkouts, root) => add(checkouts, root))
    await same(repository("work"), async (checkouts, root) => [
      await add(checkouts, root, "HEAD", await checkouts.gitEnvironment()),
      stateOf(paths(root).tree)
    ])
  })

  it("fail to be added alike", async () => {
    const taken = all(repository("work"), inside("work", git("branch", "codevisor/fig")))
    const occupied = all(repository("work"), folder("trees/fig"), file("trees/fig/mine"))
    for (const prepare of [taken, occupied, folder("work"), nothing]) {
      await same(prepare, (checkouts, root) => reasonOf(add(checkouts, root)))
    }
    await same(repository("work"), (checkouts, root) =>
      reasonOf(add(checkouts, root, "nowhere", undefined))
    )
    await same(repository("work"), (checkouts, root) =>
      reasonOf(add(checkouts, root, undefined, { PATH: "/nowhere" }))
    )
  })

  it("take back what they added alike", async () => {
    await same(repository("work"), async (checkouts, root) => {
      const { repo, tree } = paths(root)
      await add(checkouts, root)
      return [
        await checkouts.rollbackFailedWorktree(repo, tree, "codevisor/other"),
        await checkouts.rollbackFailedWorktree(repo, repo, "codevisor/fig"),
        await checkouts.rollbackFailedWorktree(repo, tree, "codevisor/fig"),
        await checkouts.rollbackFailedWorktree(repo, tree, "codevisor/fig")
      ]
    })
  })
})

const pushed = (checkouts, root) => reasonOf(checkouts.pushedBranch(paths(root).repo))

describe("branches", together, () => {
  it("are made and released alike", async () => {
    await same(repository("work"), async (checkouts, root) => {
      const { repo } = paths(root)
      return [
        await reasonOf(checkouts.checkoutNewBranch(repo, "one")),
        await reasonOf(checkouts.checkoutNewBranch(repo, "two", "HEAD")),
        await reasonOf(checkouts.checkoutNewBranch(repo, "one")),
        await reasonOf(checkouts.checkoutNewBranch(repo, "three", "nowhere")),
        await checkouts.releaseBranch(repo, "one"),
        await checkouts.releaseBranch(repo, "two"),
        await checkouts.releaseBranch(repo, "never")
      ]
    })
  })

  const names = ["Zebra", "apple", "banana/10", "banana/9", "émile", "_x", "codevisor/pear"]
  const published = all(
    repository("source"),
    inside("source", all(...names.map((name) => git("branch", name)))),
    clone("source", "work")
  )

  it("of a project are listed alike", async () => {
    const more = inside(
      "work",
      all(git("remote", "add", "up", "../source"), git("fetch", "-q", "up"))
    )
    for (const prepare of [published, all(published, more), repository("work"), folder("work")]) {
      await same(prepare, (checkouts, root) =>
        reasonOf(checkouts.listProjectGitBranches(paths(root).repo))
      )
    }
  })

  it("start worktrees alike", async () => {
    const bases = [
      undefined,
      { remote: "origin", branch: "apple" },
      { remote: "origin", branch: "missing" },
      { remote: "origin", branch: "not..valid" },
      { remote: "nobody", branch: "apple" }
    ]
    for (const prepare of [published, repository("work")]) {
      await same(prepare, async (checkouts, root) => {
        const starts = []
        for (const base of bases) {
          starts.push(await reasonOf(checkouts.worktreeStartPoint(paths(root).repo, base)))
        }
        return starts
      })
    }
  })

  it("that were pushed are found alike", async () => {
    const tracked = git("checkout", "-q", "-b", "mine", "--track", "origin/apple")
    await same(published, pushed)
    await same(all(published, inside("work", tracked)), pushed)
    await same(all(published, inside("work", git("checkout", "-q", "-b", "local"))), pushed)
    await same(all(published, inside("work", git("checkout", "-q", "--detach"))), pushed)
    await same(published, async (checkouts, root) => {
      const { repo } = paths(root)
      return [
        await checkouts.checkoutPushedBranch(repo, "apple"),
        await checkouts.checkoutPushedBranch(repo, "never"),
        stateOf(repo)
      ]
    })
  })
})

const changedTree = (tree) => {
  file("changed.txt", "changed")(tree)
  file("kept.txt", "different\n")(tree)
  file(".gitignore", "ignored\n")(tree)
  file("ignored")(tree)
  file("staged.txt")(tree)
  gitIn(tree, "add", "staged.txt")
}

const archive = async (checkouts, root, prepare = changedTree) => {
  const { repo, tree, trash } = paths(root)
  await add(checkouts, root)
  prepare(tree)
  const snapshot = await checkouts.snapshotWorktree(repo, tree, "tree-1")
  const options = { trashRoot: trash, worktreeId: "tree-1" }
  const { purge } = await checkouts.removeArchivedWorktreeFiles(
    repo,
    tree,
    "codevisor/fig",
    options
  )
  await checkouts.waitForPurge(purge)
  return snapshot
}

const restore = async (checkouts, root, snapshot, changes = {}) => {
  const { repo, trees } = paths(root)
  const { lines, listen } = heard()
  const restored = await checkouts.restoreWorktree({
    repoDir: repo,
    worktreesDirectory: trees,
    originalName: "fig",
    parentSha: snapshot.parentSha,
    snapshotRef: snapshot.snapshotRef,
    takenNames: new Set(),
    onOutput: listen,
    ...changes
  })
  return { restored, lines, state: stateOf(join(trees, restored.name)) }
}

describe("archives", together, () => {
  it("bring worktrees back alike", async () => {
    const { value } = await same(repository("work"), async (checkouts, root) => {
      const snapshot = await archive(checkouts, root)
      const listed = await checkouts.listSnapshotRefWorktreeIds(paths(root).repo)
      return { snapshot, listed, back: await restore(checkouts, root, snapshot) }
    })
    assert.deepEqual(value.listed, ["tree-1"])
    assert.ok(value.back.restored.restoredFromSnapshot)
    assert.match(value.back.state.status, /kept\.txt/)
  })

  it("include files git was told to overlook", async () => {
    await same(repository("work"), async (checkouts, root) => {
      const snapshot = await archive(checkouts, root, (tree) => {
        gitIn(tree, "update-index", "--assume-unchanged", "kept.txt")
        file("kept.txt", "hidden change\n")(tree)
      })
      return gitIn(paths(root).repo, "show", `${snapshot.snapshotSha}:kept.txt`)
    })
  })

  it("choose another name when theirs is taken", async () => {
    await same(repository("work"), async (checkouts, root) => {
      const snapshot = await archive(checkouts, root)
      gitIn(paths(root).repo, "branch", "codevisor/fig-3")
      fs.mkdirSync(join(paths(root).trees, "fig-4"))
      return restore(checkouts, root, snapshot, { takenNames: new Set(["fig", "fig-2"]) })
    })
  })

  it("start afresh without their snapshot", async () => {
    await same(repository("work"), async (checkouts, root) => {
      const snapshot = await archive(checkouts, root)
      await checkouts.deleteSnapshot(paths(root).repo, "tree-1")
      await checkouts.deleteSnapshot(paths(root).repo, "never")
      return restore(checkouts, root, snapshot)
    })
    await same(repository("work"), async (checkouts, root) => {
      const snapshot = await archive(checkouts, root)
      const gone = { snapshotRef: "refs/gone", parentSha: MISSING }
      return reasonOf(restore(checkouts, root, snapshot, gone))
    })
  })

  it("fail alike", async () => {
    await same(folder("work"), (checkouts, root) =>
      reasonOf(checkouts.snapshotWorktree(paths(root).repo, paths(root).repo, "x"))
    )
    await same(folder("work"), async (checkouts, root) => [
      await checkouts.listSnapshotRefWorktreeIds(paths(root).repo),
      (await checkouts.pruneWorktreeRegistrations(paths(root).repo)) ?? "done"
    ])
  })
})

const trashIn = (root) => ({ trashRoot: join(root, "trash"), id: "it" })

describe("the trash", together, () => {
  it("empties alike", async () => {
    const full = all(folder("old/deep"), file("old/deep/a"), folder("trash/left/over"), file("f"))
    await same(full, async (checkouts, root) => {
      const { purge } = await checkouts.trashDirectory(join(root, "old"), trashIn(root))
      await checkouts.waitForPurge(purge)
      await checkouts.waitForPurge("unknown")
      await checkouts.trashDirectory(join(root, "gone"), trashIn(root))
      await checkouts.sweepWorktreeTrash(join(root, "trash"))
      await checkouts.sweepWorktreeTrash(join(root, "none"))
    })
  })

  it("deletes in place when there's nowhere to move things", async () => {
    await same(all(folder("old/deep"), file("trash")), async (checkouts, root) => {
      const { purge } = await checkouts.trashDirectory(join(root, "old"), trashIn(root))
      await checkouts.waitForPurge(purge)
    })
  })

  it("empties many at once", async () => {
    const many = Array.from({ length: 40 }, (_, at) => `many/${at}`)
    await same(all(...many.map(folder)), async (checkouts, root) => {
      const purges = await Promise.all(
        many.map((name) => checkouts.trashDirectory(join(root, name), trashIn(root)))
      )
      await Promise.all(purges.map(({ purge }) => checkouts.waitForPurge(purge)))
    })
  })
})

const workIn = (root) => ({
  ...JSON.parse(fs.readFileSync(join(root, "saved.json"), "utf8")),
  bundle: fs.readFileSync(join(root, "bundle"))
})

describe("saved work", together, () => {
  const saved = all(
    repository("source"),
    clone("source", "work"),
    inside("source", (source) => {
      git("checkout", "-q", "-b", "feature")(source)
      all(file("more.txt"), commitAll("second"))(source)
      const head = gitIn(source, "rev-parse", "HEAD")
      file("draft.txt")(source)
      git("add", "--all")(source)
      const tree = gitIn(source, "write-tree")
      const snapshot = gitIn(source, "commit-tree", tree, "-p", head, "-m", "saved")
      const ref = "refs/codevisor/archived/saved-work"
      gitIn(source, "update-ref", ref, snapshot)
      gitIn(source, "bundle", "create", "-q", "../bundle", ref)
      fs.writeFileSync(join(source, "../saved.json"), JSON.stringify({ head, snapshot }))
    })
  )

  it("comes back alike", async () => {
    for (const branch of [{ branch: "feature" }, {}]) {
      await same(saved, async (checkouts, root) => {
        const { repo } = paths(root)
        await checkouts.restoreSavedWork(repo, { ...workIn(root), ...branch })
        return stateOf(repo)
      })
    }
  })

  it("fails alike", async () => {
    const broken = { bundle: Buffer.from("not a bundle") }
    await same(saved, async (checkouts, root) => {
      const { name, operation } = await reasonOf(
        checkouts.restoreSavedWork(paths(root).repo, { ...workIn(root), ...broken })
      )
      return { name, operation }
    })
  })
})
