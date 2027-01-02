import { execFileSync } from "node:child_process"
import { existsSync, writeFileSync } from "node:fs"
import { createServer, type Server, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it, onTestFinished } from "vitest"

import {
  alternateCloneUrl,
  cloneUrlHost,
  cloneUrlScheme,
  moreTellingFailure,
  parseCloneProgress,
  probeRemote,
  type RemoteProbeResult
} from "./git-clone.js"
import { expectInstanceOf, makeGitRepo, testTempDir } from "./git-test-support.js"
import {
  CloneError,
  cloneRepository,
  gitCurrentBranch,
  gitRemoteUrl,
  isGitWorkTree
} from "./git.js"

const silentGitDaemon = async (): Promise<string> => {
  const sockets: Array<Socket> = []
  const server: Server = createServer((socket) => {
    sockets.push(socket)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  onTestFinished(async () => {
    for (const socket of sockets) socket.destroy()
    await new Promise((resolve) => server.close(resolve))
  })
  const address = server.address()
  if (address === null || typeof address === "string") throw new Error("No port")
  return `git://127.0.0.1:${String(address.port)}/widget.git`
}

describe("clone progress", () => {
  it("reads the stage, percent, counts and transfer from git's progress lines", () => {
    expect(parseCloneProgress("remote: Enumerating objects: 1234, done.")).toEqual({
      stage: "counting"
    })
    expect(
      parseCloneProgress("Receiving objects:  45% (556/1234), 1.50 MiB | 512.00 KiB/s")
    ).toEqual({
      stage: "receiving",
      percent: 45,
      completed: 556,
      total: 1234,
      bytes: 1_572_864,
      bytesPerSecond: 524_288
    })
    expect(parseCloneProgress("Receiving objects: 100% (1234/1234), 900 bytes, done.")).toEqual({
      stage: "receiving",
      percent: 100,
      completed: 1234,
      total: 1234,
      bytes: 900
    })
    expect(parseCloneProgress("Resolving deltas: 100% (80/80), done.")).toEqual({
      stage: "resolving",
      percent: 100,
      completed: 80,
      total: 80
    })
    expect(parseCloneProgress("Updating files:  12% (3/25)")).toEqual({
      stage: "checkout",
      percent: 12,
      completed: 3,
      total: 25
    })
    expect(parseCloneProgress("fatal: repository not found")).toBeUndefined()
  })
})

describe("clone URLs", () => {
  it("swaps SSH and HTTPS forms on standard ports", () => {
    expect(alternateCloneUrl("git@github.com:acme/widget.git")).toBe(
      "https://github.com/acme/widget.git"
    )
    expect(alternateCloneUrl("ssh://git@gitlab.com/acme/widget.git")).toBe(
      "https://gitlab.com/acme/widget.git"
    )
    expect(alternateCloneUrl("https://token@github.com/acme/widget")).toBe(
      "git@github.com:acme/widget"
    )
    expect(alternateCloneUrl("ssh://git@example.com:2222/acme/widget.git")).toBeUndefined()
    expect(alternateCloneUrl("https://example.com:8443/acme/widget.git")).toBeUndefined()
    expect(alternateCloneUrl("file:///tmp/widget")).toBeUndefined()
    expect(alternateCloneUrl("/srv/git/widget")).toBeUndefined()
  })

  it("finds the host a clone authenticates against", () => {
    expect(cloneUrlHost("git@GitHub.com:acme/widget.git")).toBe("github.com")
    expect(cloneUrlHost("https://gitlab.example.com/acme/widget")).toBe("gitlab.example.com")
    expect(cloneUrlHost("file:///tmp/widget")).toBeUndefined()
    expect(cloneUrlHost("/srv/git/widget")).toBeUndefined()
  })

  it("names the transport a clone URL uses", () => {
    expect(cloneUrlScheme("https://github.com/acme/widget")).toBe("https")
    expect(cloneUrlScheme("SSH://git@github.com/acme/widget")).toBe("ssh")
    expect(cloneUrlScheme("git@github.com:acme/widget.git")).toBe("ssh")
    expect(cloneUrlScheme("file:///tmp/widget")).toBe("file")
    expect(cloneUrlScheme("/srv/git/widget")).toBe("file")
  })
})

describe("choosing between two failed probes", () => {
  type Code = RemoteProbeResult["code"]
  const failed = (code: Code): RemoteProbeResult => ({ ok: false, code, message: String(code) })

  it("reports the failure that says the most about the repository", () => {
    const cases: ReadonlyArray<readonly [Code, Code, Code]> = [
      [undefined, "repo_not_found", "repo_not_found"],
      [undefined, "auth_failed", "auth_failed"],
      ["network", "repo_not_found", "repo_not_found"],
      ["auth_failed", "repo_not_found", "repo_not_found"],
      ["repo_not_found", "auth_failed", "repo_not_found"],
      ["repo_not_found", "cancelled", "cancelled"],
      ["network", undefined, "network"]
    ]
    for (const [first, second, expected] of cases) {
      const chosen = moreTellingFailure(failed(first), failed(second))
      expect(chosen.code, `${String(first)} vs ${String(second)}`).toBe(expected)
    }
  })

  it("keeps the requested URL's failure when both say the same", () => {
    const first = failed("auth_failed")

    expect(moreTellingFailure(first, failed("auth_failed"))).toBe(first)
    expect(moreTellingFailure(failed(undefined), failed(undefined)).message).toBe("undefined")
  })
})

describe("remote probes", () => {
  it("reports a reachable remote and classifies a missing one", async () => {
    const { repo } = makeGitRepo()

    const reachable = await probeRemote(`file://${repo}`)
    const missing = await probeRemote("file:///nonexistent-origin.git")

    expect(reachable).toEqual({ ok: true, message: "" })
    expect(missing).toMatchObject({ ok: false, code: "invalid_url" })
  })

  it("gives up on a remote that never answers and stops when cancelled", async () => {
    const url = await silentGitDaemon()
    const controller = new AbortController()

    const timedOut = await probeRemote(url, process.env, undefined, 100)
    const cancelled = probeRemote(url, process.env, controller.signal)
    controller.abort()

    expect(timedOut).toEqual({
      ok: false,
      code: "network",
      message: "Timed out reaching the repository"
    })
    expect(await cancelled).toEqual({ ok: false, code: "cancelled", message: "Clone cancelled" })
  })
})

describe("cancelling a clone", () => {
  it("rejects as cancelled before and during the clone", async () => {
    const url = await silentGitDaemon()
    const destination = join(testTempDir(join(tmpdir(), "codevisor-clone-cancel-")), "checkout")
    const before = new AbortController()
    before.abort()
    const during = new AbortController()

    const early = await cloneRepository(
      url,
      destination,
      undefined,
      process.env,
      before.signal
    ).catch((cause: unknown) => cause)
    const running = cloneRepository(url, destination, undefined, process.env, during.signal).catch(
      (cause: unknown) => cause
    )
    during.abort()

    expect(expectInstanceOf(early, CloneError).code).toBe("cancelled")
    expect(expectInstanceOf(await running, CloneError).code).toBe("cancelled")
  })
})

describe("repository identity", () => {
  it("reads the configured remote, not the URL an insteadOf rule rewrites it to", async () => {
    const { repo } = makeGitRepo()
    const git = (...args: Array<string>) => execFileSync("git", args, { cwd: repo })
    git("remote", "add", "origin", "https://github.com/acme/widget.git")
    git("config", "url.http://10.0.0.5:8080/.insteadOf", "https://github.com/")

    expect(await gitRemoteUrl(repo)).toBe("https://github.com/acme/widget.git")
  })
})

describe("the branch that a clone opens", () => {
  it.each([
    { published: ["topic", "main"], opened: "main" },
    { published: ["older", "newer"], opened: "newer" }
  ])(
    "opens $opened when the remote's default branch doesn't exist",
    async ({ published, opened }) => {
      const { repo } = makeGitRepo()
      const remote = testTempDir(join(tmpdir(), "codevisor-clone-remote-"))
      execFileSync("git", ["init", "-q", "--bare", "--initial-branch", "trunk", remote])
      for (const [day, branch] of published.entries()) {
        const date = `2026-01-0${String(day + 1)}T12:00:00Z`
        execFileSync("git", ["checkout", "-q", "-B", branch], { cwd: repo })
        writeFileSync(join(repo, `${branch}.txt`), branch)
        execFileSync("git", ["add", "-A"], { cwd: repo })
        const identity = ["-c", "user.email=t@t", "-c", "user.name=t"]
        execFileSync("git", [...identity, "commit", "-q", "-m", branch], {
          cwd: repo,
          env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }
        })
        execFileSync("git", ["push", "-q", remote, branch], { cwd: repo })
      }
      const destination = join(testTempDir(join(tmpdir(), "codevisor-clone-")), "checkout")
      await cloneRepository(`file://${remote}`, destination)
      expect(await gitCurrentBranch(destination, process.env)).toBe(opened)
      expect(existsSync(join(destination, `${opened}.txt`))).toBe(true)
    }
  )

  it("leaves a clone without branches as it is", async () => {
    const { repo } = makeGitRepo()
    const remote = testTempDir(join(tmpdir(), "codevisor-clone-empty-"))
    execFileSync("git", ["init", "-q", "--bare", remote])
    execFileSync("git", ["push", "-q", remote, "HEAD:refs/tags/v1"], { cwd: repo })
    const destination = join(testTempDir(join(tmpdir(), "codevisor-clone-")), "checkout")
    await cloneRepository(`file://${remote}`, destination)
    expect(await isGitWorkTree(destination)).toBe(true)
  })
})
