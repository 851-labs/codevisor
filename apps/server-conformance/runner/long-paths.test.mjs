import assert from "node:assert/strict"
import * as fs from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { it } from "node:test"

import { startBloodRunner } from "./blood-runner.mjs"
import { gitIn, repository } from "./repositories.mjs"

const LONGEST_FOR_WINDOWS = 260
const DEEP = `src/main/java/com/example/${"configuration/".repeat(11)}ProviderImplementation.java`
const nothing = () => undefined

const withDeepFile = (root) => {
  repository("work")(root)
  const repo = join(root, "work")
  fs.mkdirSync(join(repo, dirname(DEEP)), { recursive: true })
  fs.writeFileSync(join(repo, DEEP), "first")
  gitIn(repo, "-c", "core.longpaths=true", "add", ".")
  gitIn(repo, "-c", "core.longpaths=true", "commit", "--quiet", "-m", "deep")
  return repo
}

it("a worktree, its archive and its restore keep a path that is long for Windows", async (test) => {
  const root = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), "blood-long-paths-")))
  const runner = startBloodRunner(join(root, "data"))
  test.after(async () => {
    runner.close()
    await runner.process.exited
    await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 12, retryDelay: 100 })
  })
  await runner.started
  const { checkouts } = runner
  const repo = withDeepFile(root)
  const trees = join(root, "trees")
  const tree = join(trees, "a-worktree-with-quite-a-long-name")
  const branch = "codevisor/a-worktree-with-quite-a-long-name"
  assert.ok(join(tree, DEEP).length > LONGEST_FOR_WINDOWS)

  await checkouts.addWorktree(repo, tree, branch, nothing)
  assert.equal(fs.readFileSync(join(tree, DEEP), "utf8"), "first")

  fs.writeFileSync(join(tree, DEEP), "second")
  const { parentSha, snapshotRef } = await checkouts.snapshotWorktree(repo, tree, "tree-1")
  const options = { trashRoot: join(trees, ".trash"), worktreeId: "tree-1" }
  const { purge } = await checkouts.removeArchivedWorktreeFiles(repo, tree, branch, options)
  await checkouts.waitForPurge(purge)
  assert.equal(fs.existsSync(tree), false)

  const restored = await checkouts.restoreWorktree({
    repoDir: repo,
    worktreesDirectory: trees,
    originalName: "a-worktree-with-quite-a-long-name",
    parentSha,
    snapshotRef,
    takenNames: new Set(),
    onOutput: nothing
  })
  assert.equal(fs.readFileSync(join(trees, restored.name, DEEP), "utf8"), "second")
})
