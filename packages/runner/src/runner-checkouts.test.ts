import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  CloneError,
  EnvFileError,
  GitReviewError,
  makeLocalCheckouts,
  type CheckoutService
} from "@codevisor/worktrees"
import { describe, expect, it, onTestFinished } from "vitest"

import { connectedRunner, idleRuntime } from "./test-support.js"

const localCheckouts = (): CheckoutService =>
  makeLocalCheckouts({
    gitEnvironment: () => Promise.resolve(process.env),
    findPullRequest: () => Promise.resolve(undefined)
  })

const runnerCheckouts = (checkouts: CheckoutService = localCheckouts()): CheckoutService =>
  connectedRunner(idleRuntime, { checkouts }).runner.checkouts

const tempFolder = (): string => {
  const folder = mkdtempSync(join(tmpdir(), "codevisor-runner-checkouts-"))
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

const gitRepository = (): string => {
  const repo = join(tempFolder(), "repo")
  execFileSync("git", ["init", "-b", "main", repo], { stdio: "ignore" })
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=t@example.test",
      "commit",
      "--allow-empty",
      "-m",
      "init"
    ],
    { cwd: repo, stdio: "ignore" }
  )
  return repo
}

const failureOf = async (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => expect.unreachable("expected the call to fail"),
    (cause: unknown) => cause
  )

describe("checkouts run by the runner", () => {
  it("answers questions about a checkout on the runner's machine", async () => {
    const checkouts = runnerCheckouts()
    const repo = gitRepository()
    const missing = join(repo, "missing")

    expect(await checkouts.isGitWorkTree(repo)).toBe(true)
    expect(await checkouts.gitHead(repo, process.env)).toMatchObject({ branch: "main" })
    expect(await checkouts.existingDirectories([repo, missing])).toEqual([repo])
    expect(await checkouts.directoryNames(missing)).toEqual([])
  })

  it("carries bytes to the runner", async () => {
    const received: Array<unknown> = []
    const checkouts = runnerCheckouts({
      ...localCheckouts(),
      restoreSavedWork: async (_repo, work) => {
        received.push(work.bundle)
      }
    })

    await checkouts.restoreSavedWork("/repo", {
      head: "abc",
      snapshot: "def",
      bundle: Buffer.from("bundle")
    })

    expect(received).toEqual([Buffer.from("bundle")])
    expect(received[0]).toBeInstanceOf(Buffer)
  })

  it("fails with the checkout's own error, keeping its fields", async () => {
    const checkouts = runnerCheckouts()
    const folder = tempFolder()
    const repo = gitRepository()

    const review = await failureOf(checkouts.gitDiff(folder, "uncommitted", { env: process.env }))
    const envFile = await failureOf(checkouts.readEnvFiles(repo, ["notes.txt"], process.env))
    const missing = await failureOf(checkouts.removeEmptyDirectory(join(folder, "gone")))

    expect(review).toBeInstanceOf(GitReviewError)
    expect(review).toMatchObject({ code: "not_git_repository" })
    expect(envFile).toBeInstanceOf(EnvFileError)
    expect(missing).toMatchObject({ code: "ENOENT" })
  })

  it("delivers a checkout's output to the caller as it happens", async () => {
    const lines: Array<string> = []
    const checkouts = runnerCheckouts({
      ...localCheckouts(),
      cloneRepository: (_url, destination, onOutput) => {
        onOutput?.("stderr", "Receiving objects: 50%")
        mkdirSync(destination)
        return Promise.resolve()
      }
    })
    const destination = join(tempFolder(), "clone")

    await checkouts.cloneRepository("https://example.test/repo.git", destination, (_, line) =>
      lines.push(line)
    )

    expect(lines).toEqual(["Receiving objects: 50%"])
  })

  it("lets a cancelled checkout finish with its own failure", async () => {
    const checkouts = runnerCheckouts({
      ...localCheckouts(),
      cloneRepository: (_url, _destination, _onOutput, _env, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () =>
            reject(new CloneError("Clone cancelled", "cancelled"))
          )
        })
    })
    const controller = new AbortController()

    const cloning = failureOf(
      checkouts.cloneRepository(
        "https://example.test/repo.git",
        join(tempFolder(), "clone"),
        undefined,
        process.env,
        controller.signal
      )
    )
    await new Promise((resolve) => setImmediate(resolve))
    controller.abort()
    const failure = await cloning

    expect(failure).toBeInstanceOf(CloneError)
    expect(failure).toMatchObject({ code: "cancelled", message: "Clone cancelled" })
  })
})
