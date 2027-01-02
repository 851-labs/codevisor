import { execFile, spawn } from "node:child_process"
import { realpathSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join, resolve as resolvePath } from "node:path"

import type { BranchDiffTotals, GitHead } from "@codevisor/api"

import { cloneCancelled, nonInteractiveGitEnvironment, parseCloneProgress } from "./git-clone.js"
import {
  gitExecutable,
  gitInstallationFor,
  gitMissingMessage,
  GitMissingError
} from "./git-command.js"
import { CloneError, classifyCloneFailure, GitError, gitFailureMessage } from "./git-errors.js"
import { GitCommandOutput, type GitOutputListener } from "./git-output.js"
import { type CommandPriority, withPriority } from "./low-priority.js"

export { CloneError, type CloneFailureCode, classifyCloneFailure, GitError } from "./git-errors.js"
export * from "./git-clone.js"
export * from "./git-command.js"
export * from "./git-installation.js"

export {
  sanitizeGitOutputLine,
  type GitOutputListener,
  type GitOutputStream
} from "./git-output.js"

export interface GitRunOptions {
  readonly priority?: CommandPriority | undefined
  readonly maxBuffer?: number
  readonly signal?: AbortSignal | undefined
}

const git = (
  operation: string,
  args: ReadonlyArray<string>,
  cwd: string,
  env?: NodeJS.ProcessEnv,
  options: GitRunOptions = {}
): Promise<string> =>
  new Promise((resolve, reject) => {
    const { signal } = options
    if (signal?.aborted === true) {
      reject(new GitError(operation, "Git was stopped before it started"))
      return
    }
    const command = withPriority(gitExecutable(env), args, options.priority)
    const child = execFile(
      command.command,
      command.args,
      {
        windowsHide: true,
        cwd,
        maxBuffer: options.maxBuffer ?? 1024 * 1024,
        ...(env === undefined ? {} : { env })
      },
      (error, stdout, stderr) => {
        signal?.removeEventListener("abort", stop)
        if (error !== null) {
          reject(new GitError(operation, gitFailureMessage(error, stderr)))
          return
        }
        resolve(stdout.trim())
      }
    )
    const stop = (): void => void child.kill()
    signal?.addEventListener("abort", stop, { once: true })
  })

const gitRaw = (
  operation: string,
  args: ReadonlyArray<string>,
  cwd: string,
  env?: NodeJS.ProcessEnv
): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(
      gitExecutable(env),
      args,
      { windowsHide: true, cwd, ...(env === undefined ? {} : { env }) },
      (error, stdout, stderr) => {
        if (error !== null) {
          reject(new GitError(operation, gitFailureMessage(error, stderr)))
          return
        }
        resolve(stdout)
      }
    )
  })

export const runGit = (
  operation: string,
  args: ReadonlyArray<string>,
  cwd: string,
  env?: NodeJS.ProcessEnv,
  options?: GitRunOptions
): Promise<string> => git(operation, args, cwd, env, options)

export const isGitWorkTree = async (dir: string): Promise<boolean> => {
  try {
    return (await git("rev-parse", ["rev-parse", "--is-inside-work-tree"], dir)) === "true"
  } catch (cause) {
    if (cause instanceof GitMissingError) throw cause
    return false
  }
}

export const gitCurrentBranch = async (
  dir: string,
  env: NodeJS.ProcessEnv
): Promise<string | null> => {
  const branch = await runGit(
    "current-branch",
    ["symbolic-ref", "--short", "--quiet", "HEAD"],
    dir,
    env
  ).catch(() => null)
  return branch === null || branch.length === 0 ? null : branch
}

export const gitHead = async (dir: string, env: NodeJS.ProcessEnv): Promise<GitHead> => {
  const branch = await gitCurrentBranch(dir, env)
  if (branch !== null) return { branch }

  const commit = await gitShortHead(dir, env)
  if (commit === null) return { branch: null }

  return { branch: null, detachedHead: commit }
}

export const gitRemoteUrl = async (
  dir: string,
  env?: NodeJS.ProcessEnv
): Promise<string | undefined> => {
  const remoteUrl = (remote: string): Promise<string> =>
    git("remote-url", ["config", "--get", `remote.${remote}.url`], dir, env)
  try {
    return await remoteUrl("origin")
  } catch {}
  try {
    const first = (await git("list-remotes", ["remote"], dir, env))
      .split("\n")
      .map((name) => name.trim())
      .find((name) => name.length > 0)
    if (first === undefined) return undefined
    return await remoteUrl(first)
  } catch {
    return undefined
  }
}

export const listCodevisorWorktreeBranchNames = (
  repoDir: string,
  env?: NodeJS.ProcessEnv
): Promise<ReadonlyArray<string>> =>
  listRefNames("list-codevisor-branches", "refs/heads/codevisor/", 3, repoDir, env)

export const listRemoteCodevisorBranchNames = (
  repoDir: string,
  env?: NodeJS.ProcessEnv
): Promise<ReadonlyArray<string>> =>
  listRefNames("list-remote-codevisor-branches", "refs/remotes/*/codevisor/*", 4, repoDir, env)

const listRefNames = async (
  operation: string,
  pattern: string,
  strippedComponents: number,
  repoDir: string,
  env: NodeJS.ProcessEnv | undefined
): Promise<ReadonlyArray<string>> => {
  const output = await gitRaw(
    operation,
    ["for-each-ref", `--format=%(refname:strip=${String(strippedComponents)})`, pattern],
    repoDir,
    env
  )
  return output
    .split("\n")
    .map((name) => name.trim())
    .filter((name) => name.length > 0)
}

export const isWorktreeBranchCollision = (cause: unknown): boolean =>
  cause instanceof GitError && /branch named ['"].+['"] already exists/i.test(cause.message)

export const branchDiffBaseRefs = ["origin/HEAD", "origin/main", "origin/master", "main", "master"]

export const parseGitNumstat = (numstat: string): BranchDiffTotals => {
  const totals = { added: 0, removed: 0 }
  for (const line of numstat.split("\n")) {
    const fields = line.split("\t")
    if (fields.length < 2) continue
    totals.added += Number.parseInt(fields[0]!, 10) || 0
    totals.removed += Number.parseInt(fields[1]!, 10) || 0
  }
  return totals
}

export async function untrackedLineCount(path: string): Promise<number> {
  try {
    const data = await readFile(path)
    if (data.length === 0 || data.length > 4_000_000) return 0
    if (data.subarray(0, 8192).includes(0)) return 0
    let newlines = 0
    for (const byte of data) {
      if (byte === 10) newlines += 1
    }
    return data.at(-1) === 10 ? newlines : newlines + 1
  } catch {
    return 0
  }
}

export const gitBranchDiffTotals = async (
  directory: string
): Promise<BranchDiffTotals | undefined> => {
  if (!(await isGitWorkTree(directory))) return undefined
  try {
    let base = "HEAD"
    for (const ref of branchDiffBaseRefs) {
      try {
        const candidate = await git("merge-base", ["merge-base", "HEAD", ref], directory)
        if (candidate !== "") {
          base = candidate
          break
        }
      } catch {}
    }
    const totals = parseGitNumstat(await git("branch-diff", ["diff", "--numstat", base], directory))
    const untracked = await gitRaw(
      "untracked-files",
      ["ls-files", "--others", "--exclude-standard", "-z"],
      directory
    )
    let untrackedAdditions = 0
    for (const path of untracked.split("\0")) {
      if (path !== "") untrackedAdditions += await untrackedLineCount(join(directory, path))
    }
    return {
      added: totals.added + untrackedAdditions,
      removed: totals.removed
    }
  } catch {
    return undefined
  }
}

export const addWorktree = (
  repoDir: string,
  path: string,
  branch: string,
  onOutput?: GitOutputListener,
  startPoint?: string,
  env?: NodeJS.ProcessEnv
): Promise<void> =>
  new Promise((resolve, reject) => {
    const args = ["worktree", "add", path, "-b", branch]
    if (startPoint !== undefined) {
      args.push(startPoint)
    }
    const child = spawn(gitExecutable(env), args, {
      windowsHide: true,
      cwd: repoDir,
      ...(env === undefined ? {} : { env })
    })
    const output = new GitCommandOutput(child, onOutput)
    const settle = (failure: GitError | undefined): void => {
      output.flush()
      if (failure === undefined) {
        resolve()
      } else {
        reject(failure)
      }
    }
    child.once("error", (cause) => {
      settle(new GitError("worktree", cause.message))
    })
    child.once("close", (code) => {
      const stderrText = output.stderrLines.join("\n").trim()
      settle(
        code === 0
          ? undefined
          : new GitError(
              "worktree",
              stderrText.length > 0
                ? stderrText
                : `git worktree add exited with code ${String(code)}`
            )
      )
    })
  })

export const checkoutNewBranch = async (
  repoDir: string,
  branch: string,
  startPoint?: string,
  env?: NodeJS.ProcessEnv
): Promise<void> => {
  const from = startPoint === undefined ? [] : [startPoint]
  await runGit("checkout-new-branch", ["checkout", "-b", branch, ...from], repoDir, env)
}

export const cloneRepository = (
  url: string,
  destination: string,
  onOutput?: GitOutputListener,
  env: NodeJS.ProcessEnv = process.env,
  signal?: AbortSignal
): Promise<void> =>
  new Promise((resolve, reject) => {
    const child = spawn(cloneExecutable(env), ["clone", "--progress", "--", url, destination], {
      windowsHide: true,
      env: { ...nonInteractiveGitEnvironment(env), GIT_PROGRESS_DELAY: "0", LC_ALL: "C" },
      ...(signal === undefined ? {} : { signal })
    })
    const output = new GitCommandOutput(child, onOutput)
    const settle = (failure: CloneError | undefined): void => {
      output.flush()
      if (failure === undefined) {
        resolve()
      } else {
        reject(failure)
      }
    }
    child.once("error", (cause) => {
      settle(signal?.aborted === true ? cloneCancelled() : new CloneError(cause.message, undefined))
    })
    child.once("close", (code) => {
      if (code === 0) {
        if (!output.stderrLines.some((line) => line.includes(missingDefaultBranch))) {
          settle(undefined)
          return
        }
        checkOutPublishedBranch(destination, env).then(
          () => settle(undefined),
          (cause: Error) =>
            settle(new CloneError(cause.message, classifyCloneFailure(cause.message)))
        )
        return
      }
      const stderrText = output.stderrLines
        .filter((line) => parseCloneProgress(line) === undefined)
        .join("\n")
        .trim()
      const message =
        stderrText.length > 0 ? stderrText : `git clone exited with code ${String(code)}`
      settle(new CloneError(message, classifyCloneFailure(stderrText)))
    })
  })

const missingDefaultBranch = "remote HEAD refers to nonexistent ref"

const checkOutPublishedBranch = async (repoDir: string, env: NodeJS.ProcessEnv): Promise<void> => {
  const listed = await runGit(
    "list-published-branches",
    ["for-each-ref", "--sort=-committerdate", "--format=%(refname:strip=3)", "refs/remotes/origin"],
    repoDir,
    env
  )
  const branches = listed.split("\n").filter((branch) => branch.length > 0)
  const branch = ["main", "master"].find((name) => branches.includes(name)) ?? branches[0]
  if (branch === undefined) return
  await runGit(
    "checkout-published-branch",
    ["checkout", "-b", branch, "--track", `origin/${branch}`],
    repoDir,
    env
  )
}

const cloneExecutable = (env: NodeJS.ProcessEnv): string => {
  const installation = gitInstallationFor(env)
  if (installation.state === "missing") throw new CloneError(gitMissingMessage, undefined)

  return installation.path
}

export const releaseBranch = async (
  repoDir: string,
  branch: string,
  env?: NodeJS.ProcessEnv
): Promise<boolean> => {
  try {
    await runGit("branch-delete", ["branch", "-D", branch], repoDir, env, { priority: "utility" })
    return true
  } catch {
    return false
  }
}

export const removeWorktree = (
  repoDir: string,
  path: string,
  env?: NodeJS.ProcessEnv,
  priority?: CommandPriority
): Promise<string> =>
  git("worktree", ["worktree", "remove", path, "--force"], repoDir, env, { priority })

const canonicalPath = (candidate: string): string => {
  try {
    return realpathSync(candidate)
  } catch {
    return resolvePath(candidate)
  }
}

export const rollbackFailedWorktree = async (
  repoDir: string,
  path: string,
  branch: string,
  env?: NodeJS.ProcessEnv
): Promise<boolean> => {
  const records = (
    await gitRaw("worktree-list", ["worktree", "list", "--porcelain", "-z"], repoDir, env)
  )
    .split("\0\0")
    .map((record) => record.split("\0"))
  const expectedPath = canonicalPath(path)
  const ownsCheckout = records.some((fields) => {
    const registeredPath = fields
      .find((field) => field.startsWith("worktree "))
      ?.slice("worktree ".length)
    return (
      registeredPath !== undefined &&
      canonicalPath(registeredPath) === expectedPath &&
      fields.includes(`branch refs/heads/${branch}`)
    )
  })
  if (!ownsCheckout) {
    return false
  }
  await removeWorktree(repoDir, path, env)
  await git("worktree-branch", ["branch", "-D", branch], repoDir, env)
  return true
}

const gitShortHead = (dir: string, env: NodeJS.ProcessEnv): Promise<string | null> =>
  runGit("short-head", ["rev-parse", "--short", "HEAD"], dir, env).catch(() => null)
