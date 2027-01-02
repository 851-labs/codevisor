import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { describe, it } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"

import { startBloodRunner } from "./blood-runner.mjs"
import { nodeCheckouts } from "./node-checkouts.mjs"
import { clone, git, inside, repository } from "./repositories.mjs"
import { all, file, folder, link, nothing, startComparing } from "./same.mjs"

const runnerPackage = new URL("../../../packages/runner/package.json", import.meta.url)
const { Effect } = createRequire(runnerPackage)("effect")
const { same, started } = startComparing("checkouts", nodeCheckouts)

const answerOf = (work) => work.catch(({ name, operation }) => `${name} in ${operation}`)

const everyLookup = (path) => async (checkouts, root) => {
  const at = join(root, path)
  const env = await checkouts.gitEnvironment()
  return [
    await answerOf(checkouts.isGitWorkTree(at)),
    await answerOf(checkouts.gitCurrentBranch(at, env)),
    await answerOf(checkouts.gitHead(at, env)),
    (await answerOf(checkouts.gitRemoteUrl(at, env))) ?? null,
    (await answerOf(checkouts.gitRemoteUrl(at))) ?? null,
    await answerOf(checkouts.listCodevisorWorktreeBranchNames(at, env)),
    await answerOf(checkouts.listRemoteCodevisorBranchNames(at))
  ]
}

describe("repositories", { concurrency: true }, () => {
  it("are described alike", async () => {
    const branches = all(git("branch", "codevisor/pear"), git("branch", "codevisor/deep/fig"))
    await same(repository("work"), everyLookup("work"))
    await same(all(repository("work"), inside("work", branches)), everyLookup("work"))
    await same(
      all(repository("work"), inside("work", git("checkout", "-q", "--detach"))),
      everyLookup("work")
    )
    await same(
      all(repository("source"), inside("source", branches), clone("source", "work")),
      everyLookup("work")
    )
    await same(
      all(repository("work"), inside("work", git("remote", "add", "upstream", "git@h.test:a/b"))),
      everyLookup("work")
    )
  })

  it("are missing alike", async () => {
    await same(folder("plain"), everyLookup("plain"))
    await same(all(folder("empty"), inside("empty", git("init", "-q"))), everyLookup("empty"))
    await same(nothing, everyLookup("gone"))
    await same(nothing, (checkouts, root) =>
      checkouts.listCodevisorWorktreeBranchNames(join(root, "gone"))
    )
    await same(folder("plain"), (checkouts, root) =>
      checkouts.listCodevisorWorktreeBranchNames(join(root, "plain"))
    )
  })

  it("need git alike", async () => {
    const env = { PATH: "/nowhere" }
    await same(repository("work"), async (checkouts, root) => {
      const at = join(root, "work")
      return [
        await checkouts.gitHead(at, env),
        await checkouts
          .listCodevisorWorktreeBranchNames(at, env)
          .catch(({ name, message, operation }) => ({ name, message, operation }))
      ]
    })
  })
})

const named = (paths, root) => paths.map((path) => join(root, path))

describe("folders", () => {
  it("are found, made and removed alike", async () => {
    const type = process.platform === "win32" ? "junction" : "dir"
    const some = all(folder("a/b"), file("f"), link("a", "l", type), link("gone", "broken", type))
    const paths = ["a", "f", "l", "broken", "gone", "a/b"]
    await same(some, async (checkouts, root) => [
      await checkouts.existingDirectories(named(paths, root)),
      await checkouts.existingPaths(named(paths, root)),
      (await checkouts.directoryNames(root)).toSorted(),
      await checkouts.directoryNames(join(root, "gone")),
      await checkouts.directoryNames(join(root, "f"))
    ])
    await same(some, (checkouts, root) => checkouts.createDirectory(join(root, "x/y/z")))
    await same(some, (checkouts, root) => checkouts.createDirectory(join(root, "f")))
    await same(some, (checkouts, root) => checkouts.createDirectory(join(root, "f/inner")))
    for (const path of ["a", "l", "gone", "f"]) {
      await same(some, (checkouts, root) => checkouts.removeDirectory(join(root, path)))
    }
    for (const path of ["a", "a/b", "l", "gone", "f"]) {
      await same(some, (checkouts, root) => checkouts.removeEmptyDirectory(join(root, path)))
    }
  })

  it("are measured alike", async () => {
    const large = all(folder("a"), file("a/one", "x".repeat(300_000)), file("two", "y"))
    const { value } = await same(large, (checkouts, root) => checkouts.directorySize(root))
    assert.ok(value >= 300_000)
    await same(nothing, (checkouts, root) => checkouts.directorySize(join(root, "gone")))
  })
})

const withLongPathsThatNodeGivesGitFrom123 = (env) => {
  if (process.platform !== "win32") return { ...env }
  const at = env.GIT_CONFIG_COUNT ?? "0"
  return {
    ...env,
    GIT_CONFIG_COUNT: String(Number(at) + 1),
    [`GIT_CONFIG_KEY_${at}`]: "core.longpaths",
    [`GIT_CONFIG_VALUE_${at}`]: "true"
  }
}

describe("the shell environment", () => {
  it("is resolved alike, but Node lets Git use long paths on Windows only from 0.1.123", async () => {
    const [inNode, inBlood] = await Promise.all([
      nodeCheckouts().gitEnvironment(),
      started.runner.checkouts.gitEnvironment()
    ])
    const changing = ["_", "SHLVL", "NODE_TEST_CONTEXT"]
    for (const name of changing) {
      delete inNode[name]
      delete inBlood[name]
    }
    assert.deepEqual(inBlood, withLongPathsThatNodeGivesGitFrom123(inNode))
  })

  it("finds the same git", async () => {
    await same(nothing, (checkouts) => checkouts.gitInstallation())
  })

  it("follows a folder in the background and starts over when it's refreshed", async () => {
    if (process.platform === "win32") {
      const checkouts = started.runner.checkouts
      const before = await checkouts.gitEnvironment(started.base)
      await Effect.runPromise(started.runner.agents.refreshEnvironment)
      const after = await checkouts.gitEnvironment(started.base)
      assert.equal(after.PATH, before.PATH)
      assert.equal(after.PATH, (await checkouts.gitEnvironment()).PATH)
      return
    }
    const shell = join(started.base, "shell")
    const extra = join(started.base, "extra")
    writeFileSync(extra, "/first")
    writeFileSync(shell, `#!/bin/sh\necho "PATH=$PWD/bin:$(cat ${extra})"\n`, { mode: 0o755 })
    const env = { ...process.env, SHELL: shell }
    const runner = startBloodRunner(join(started.base, "other"), { env })
    const pathIn = async (path) => (await runner.checkouts.gitEnvironment(path)).PATH
    const own = `${started.base}/bin:/first`

    const [before] = [await pathIn(), await pathIn(started.base)]
    assert.ok(!before.startsWith(own))
    while (!(await pathIn(started.base)).startsWith(own)) await sleep(20)

    writeFileSync(extra, "/second")
    assert.equal(await pathIn(), before)
    await Effect.runPromise(runner.agents.refreshEnvironment).catch(() => undefined)
    assert.match(await pathIn(), /\/bin:\/second:/)
    assert.match(await pathIn(started.base), /\/bin:\/second:/)
    runner.close()
  })
})
