import assert from "node:assert/strict"
import fs from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { inspectCloneFolder, inspectProjectFolder } from "./project-folder.mjs"

function fixture(t) {
  const root = fs.mkdtempSync(join(tmpdir(), "blood-project-"))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return fs.realpathSync.native(root)
}

function directory(root, name) {
  const path = join(root, name)
  fs.mkdirSync(path, { recursive: true })
  return path
}

function repository(root, name) {
  const path = directory(root, name)
  const git = directory(path, ".git")
  directory(git, "objects")
  directory(git, "refs/heads")
  fs.writeFileSync(join(git, "HEAD"), "ref: refs/heads/main\n")
  fs.writeFileSync(join(git, "config"), "[core]\n\tbare = false\n")
  return path
}

function eligible(path) {
  const { dev, ino, birthtimeNs } = fs.statSync(path, { bigint: true })
  assert.deepEqual(inspectProjectFolder(path), [dev, ino, birthtimeNs])
}

function rejected(path) {
  assert.throws(
    () => inspectProjectFolder(path),
    (error) =>
      error.constructor === Error &&
      error.message === "Project folder unavailable" &&
      !("cause" in error) &&
      !("path" in error)
  )
}

test("inspection reports the current directory identity even when the path is reused", (t) => {
  const root = fixture(t)
  const path = directory(root, "Project + 文書")
  eligible(path)
  const original = inspectProjectFolder(path)

  fs.renameSync(path, join(root, "previous"))
  rejected(path)
  fs.mkdirSync(path)
  eligible(path)
  assert.notDeepEqual(inspectProjectFolder(path), original)
})

test("ordinary repositories can own worktrees and contain selectable subfolders", (t) => {
  const repo = repository(fixture(t), "codevisor/repos/app")
  const git = join(repo, ".git")
  const admin = directory(git, "worktrees/topic")
  fs.writeFileSync(join(admin, "commondir"), "../..\n")

  eligible(repo)
  eligible(directory(repo, "packages/client"))
  rejected(git)
  rejected(admin)
})

test("ordinary names outside managed roots are allowed", (t) => {
  const root = fixture(t)
  fs.writeFileSync(join(root, "commondir"), "")
  for (const name of ["bots", "workspaces", "worktrees", ".github", "app.noindex", "site.git"]) {
    eligible(directory(root, name))
  }
})

test("only canonical absolute paths with intact names are eligible", (t) => {
  const root = fixture(t)
  const path = directory(root, "app")
  for (const input of [
    undefined,
    null,
    Buffer.from(path),
    "",
    "/",
    "app",
    path + "/",
    path + "/.",
    root + "//app",
    root + "/app/../app",
    path + "\0"
  ]) {
    rejected(input)
  }

  for (const name of ["   ", "a\nb", "a\u0085b", "a\u202Eb", "a\u2028b", "a\uFFFDb"]) {
    rejected(directory(root, name))
  }
  rejected(join(root, "a\uD800b"))
})

test("files and symlinks at the selection or an ancestor are rejected", (t) => {
  const root = fixture(t)
  const file = join(root, "file")
  fs.writeFileSync(file, "")
  rejected(file)

  const target = directory(root, "target")
  directory(target, "nested")
  const link = join(root, "alias")
  fs.symlinkSync(target, link)
  rejected(link)
  rejected(join(link, "nested"))
})

test("read and search access are required without requiring write access", (t) => {
  const root = fixture(t)
  const { R_OK, X_OK } = fs.constants
  let allowed = R_OK | X_OK
  t.mock.method(fs, "accessSync", (path, mode) => {
    if (path === root && (mode & ~allowed) !== 0) throw new Error("Access denied " + path)
  })

  eligible(root)
  allowed = R_OK
  rejected(root)
  allowed = X_OK
  rejected(root)
})

test("a Git pointer appearing after selection also invalidates descendants", (t) => {
  const root = fixture(t)
  const child = directory(root, "child")
  eligible(child)

  const marker = join(root, ".git")
  fs.writeFileSync(marker, "gitdir: ../untrusted\n")
  rejected(root)
  rejected(child)
  fs.writeFileSync(marker, "malformed")
  rejected(root)
})

test("linked Git metadata and redirected repository files are rejected", (t) => {
  const root = fixture(t)
  const repo = directory(root, "repo")
  const metadata = directory(root, "metadata")
  fs.symlinkSync(metadata, join(repo, ".git"))
  rejected(repo)

  const entries = ["commondir", "gitdir", "config", "config.worktree", "HEAD", "objects", "refs"]
  for (const name of entries) {
    const project = directory(root, name + "-project")
    const git = directory(project, ".git")
    fs.symlinkSync(join(root, "missing"), join(git, name))
    rejected(project)
  }

  fs.writeFileSync(join(metadata, "commondir"), "../..\n")
  fs.writeFileSync(join(metadata, "gitdir"), "../../checkout/.git\n")
  rejected(metadata)

  const project = directory(root, "redirected")
  const git = directory(project, ".git")
  fs.writeFileSync(join(git, "commondir"), "../../metadata\n")
  rejected(project)
})

test("Codevisor storage and its descendants cannot be added as projects", (t) => {
  const root = fixture(t)
  for (const name of [
    ".codevisor/data",
    ".codevisor-development/instances",
    "worktrees.noindex/project/topic",
    "workspaces.noindex",
    "bots.noindex/helper",
    ".trash.noindex/project",
    "codevisor/bots/helper",
    "codevisor/workspaces/scratch",
    "codevisor/.trash/topic",
    "codevisor/289b45ce-24b2-484f-b7de-2868781150ae/topic"
  ]) {
    rejected(directory(root, name))
  }
})

function development(t) {
  const root = fixture(t)
  const repo = directory(root, "codevisor/worktrees.noindex/project/topic")
  fs.writeFileSync(join(repo, ".git"), "gitdir: ../metadata\n")
  const repos = directory(repo, "tmp/.codevisor/repos")
  return { root, repo, repos }
}

function unavailable(repo, path) {
  assert.throws(() => inspectCloneFolder(repo, path), {
    name: "Error",
    message: "Project folder unavailable"
  })
}

test("only clone inspection admits a direct repository in the active development worktree", (t) => {
  const { root, repo, repos } = development(t)
  const clone = repository(repos, "app-2")
  const ordinary = repository(root, "sources/app")
  for (const path of [clone, ordinary]) {
    const { dev, ino, birthtimeNs } = fs.statSync(path, { bigint: true })
    assert.deepEqual(inspectCloneFolder(repo, path), [dev, ino, birthtimeNs])
  }
  rejected(clone)
  unavailable(root, clone)
  unavailable(repo + "/.", clone)
  unavailable(repo, clone + "/")
  unavailable(repo, repos)
  unavailable(repo, repository(clone, "nested"))
  unavailable(repo, repository(repo, "tmp/.codevisor/data/app"))
  unavailable(repo, repository(repos, "bots.noindex"))
  unavailable(repo, repository(root, "worktrees.noindex/project/topic"))
})

test("clone inspection requires independent ordinary Git metadata at the target", (t) => {
  const { root, repo, repos } = development(t)
  const ordinary = repository(root, "source")
  const nested = directory(ordinary, "packages")
  eligible(nested)
  unavailable(repo, nested)
  unavailable(repo, directory(repos, "empty"))

  const linked = directory(repos, "linked")
  fs.writeFileSync(join(linked, ".git"), "gitdir: ../other\n")
  unavailable(repo, linked)

  const redirected = repository(repos, "redirected")
  fs.writeFileSync(join(redirected, ".git/commondir"), "../metadata\n")
  unavailable(repo, redirected)

  const config = repository(repos, "config-link")
  fs.renameSync(join(config, ".git/config"), join(root, "config"))
  fs.symlinkSync(join(root, "config"), join(config, ".git/config"))
  unavailable(repo, config)

  const parent = repository(repos, "valid")
  fs.writeFileSync(join(repos, ".git"), "gitdir: ../other\n")
  unavailable(repo, parent)
})

test("no component of a development clone path can redirect through a symlink", (t) => {
  const { root, repo, repos } = development(t)
  const clone = repository(repos, "app")
  const moved = join(root, "moved")
  for (const folder of [clone, repos, join(repo, "tmp/.codevisor"), join(repo, "tmp"), repo]) {
    fs.renameSync(folder, moved)
    fs.symlinkSync(moved, folder)
    unavailable(repo, clone)
    fs.unlinkSync(folder)
    fs.renameSync(moved, folder)
  }
})

test("replacing a development parent invalidates an otherwise unchanged checkout", (t) => {
  const { repo, repos } = development(t)
  const clone = repository(repos, "app")
  const moved = repos + "-old"
  const access = fs.accessSync
  let replaced = false
  t.mock.method(fs, "accessSync", (path, mode) => {
    if (!replaced && path === clone) {
      replaced = true
      fs.renameSync(repos, moved)
      fs.mkdirSync(repos)
      fs.renameSync(join(moved, "app"), clone)
    }
    access(path, mode)
  })
  unavailable(repo, clone)
  assert.equal(replaced, true)
})
