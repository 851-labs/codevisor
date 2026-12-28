import { execFile } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { gitDiff, gitExecutable, runGit } from "@codevisor/worktrees"
import { expect, it, onTestFinished, vi } from "vitest"

import { ensureAgentCheckout } from "./agent-checkout.js"
import { startManagedGit } from "./managed-git.js"
import { gitIdentity, recordTurnStart } from "./managed-work.js"

const repoUrl = "https://github.com/Acme/Runner.git"
const origin = "https://cloud.example.test"

const checkout = async () => {
  const home = mkdtempSync(join(tmpdir(), "cv-git-"))
  onTestFinished(() => {
    vi.unstubAllEnvs()
    rmSync(home, { recursive: true, force: true })
  })
  vi.stubEnv("HOME", home)
  vi.stubEnv("XDG_CONFIG_HOME", join(home, ".config"))
  vi.stubEnv("GIT_CONFIG_GLOBAL", join(home, ".gitconfig"))
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1")
  vi.stubEnv("GIT_CONFIG_COUNT", "0")
  vi.stubEnv("GIT_CONFIG_PARAMETERS", undefined)
  vi.stubEnv("GIT_TERMINAL_PROMPT", "0")
  vi.stubEnv("GIT_ASKPASS", "false")

  const folderPath = join(home, "project")
  const dataDir = join(home, "runner's data")
  mkdirSync(folderPath)
  const git = (...args: string[]) => runGit("test", args, folderPath, gitIdentity())
  await git("init", "-b", "main")
  await git("commit", "--allow-empty", "-m", "start")
  await git("remote", "add", "origin", repoUrl)
  const project = {
    folderPath,
    repoUrl,
    sandboxId: "runner-1",
    id: "project-1",
    name: "Project",
    accountId: "account",
    credentialId: "codex",
    createdAt: "2026-12-01T00:00:00Z"
  }
  return { project, dataDir, home, git }
}

interface CredentialResult {
  readonly ok: boolean
  readonly stdout: string
  readonly stderr: string
}

const credential = (cwd: string, url = repoUrl, action = "fill", input = "") =>
  new Promise<CredentialResult>((resolve) => {
    const child = execFile(
      gitExecutable(),
      ["credential", action],
      { cwd },
      (error, stdout, stderr) => resolve({ ok: !error, stdout, stderr })
    )
    child.stdin!.end("url=" + url + "\n" + input + "\n")
  })

it("authenticates an existing checkout and its worktrees through updates without saving the token", async () => {
  const { project, dataDir, home, git } = await checkout()
  const cwd = project.folderPath
  await git("config", "--global", "credential.helper", "store")
  const userConfig = join(home, "preferences")
  writeFileSync(userConfig, "[user]\n  name = Sandbox Developer\n")
  await git("config", "--local", "include.path", userConfig)
  const agent = crypto.randomUUID()
  const worktree = cwd + "-worktrees/" + agent
  await ensureAgentCheckout(cwd, agent, worktree)

  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ gitToken: "first-secret" }))
    .mockResolvedValueOnce(Response.json({ gitToken: "rotated-secret" }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
  const cloud = { api: () => origin, apiKey: "machine-secret", fetch: send }
  const log = vi.fn()
  const start = () => startManagedGit(dataDir, project, cloud, log)
  const initial = await start()
  try {
    expect(send).not.toHaveBeenCalled()
    expect(statSync(join(dataDir, "git")).mode & 0o777).toBe(0o700)
    const result = await credential(cwd)
    expect(result.ok).toBe(true)
    expect(result.stdout).toContain("username=x-access-token\npassword=first-secret")
    expect(send).toHaveBeenCalledWith(
      origin + "/api/machine/sandboxes/runner-1/git-credential",
      expect.objectContaining({
        method: "POST",
        redirect: "error",
        headers: expect.objectContaining({ "x-api-key": "machine-secret" }),
        body: JSON.stringify({ projectId: project.id, repoUrl })
      })
    )
    expect((await credential(cwd, repoUrl, "approve", result.stdout)).ok).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)
    expect(existsSync(join(home, ".git-credentials"))).toBe(false)
    expect(await git("config", "--global", "credential.helper")).toBe("store")
  } finally {
    await initial?.close()
  }
  expect((await credential(cwd)).ok).toBe(false)

  const updated = await start()
  try {
    expect((await credential(worktree)).stdout).toContain("password=rotated-secret")
    expect((await credential(cwd)).ok).toBe(false)
    expect(send).toHaveBeenCalledTimes(3)
    expect(await git("config", "--get-urlmatch", "http.followRedirects", repoUrl)).toBe("false")
    expect(await git("config", "--list")).not.toMatch(/secret|Authorization/i)
    expect(await git("config", "user.name")).toBe("Sandbox Developer")
    expect(await git("remote", "get-url", "origin")).toBe(repoUrl)
    expect(log).not.toHaveBeenCalled()
  } finally {
    await updated?.close()
  }
})

it("leaves a linked Git configuration untouched on runner startup", async () => {
  const { project, dataDir, home } = await checkout()
  const local = join(project.folderPath, ".git", "config")
  const outside = join(home, "outside")
  renameSync(local, outside)
  symlinkSync(outside, local)
  const before = readFileSync(outside)
  const log = vi.fn()
  const helper = await startManagedGit(
    dataDir,
    project,
    { api: () => origin, apiKey: "machine-secret", fetch: vi.fn() },
    log
  )
  try {
    expect(log).toHaveBeenCalledOnce()
    expect(readFileSync(outside)).toEqual(before)
    expect((await credential(project.folderPath)).ok).toBe(false)
  } finally {
    await helper?.close()
  }
})

it("refuses other URLs and never exposes a rejected or malformed GitHub sign-in", async () => {
  const { project, dataDir } = await checkout()
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ gitToken: "bad-secret\nusername=bad" }))
    .mockResolvedValueOnce(new Response("private error", { status: 403 }))
    .mockRejectedValueOnce(new Error("private error"))
  const log = vi.fn()
  const helper = await startManagedGit(
    dataDir,
    project,
    { api: () => origin, apiKey: "machine-secret", fetch: send },
    log
  )
  try {
    for (const url of [
      repoUrl + "/nested",
      "https://github.com/Acme/Other.git",
      "https://github.com.example.test/Acme/Runner.git",
      "http://github.com/Acme/Runner.git"
    ]) {
      expect((await credential(project.folderPath, url)).ok).toBe(false)
    }
    expect(send).not.toHaveBeenCalled()
    for (const reason of ["malformed", "refused", "unavailable"]) {
      const result = await credential(project.folderPath)
      expect(result.ok, reason).toBe(false)
      expect(result.stdout + result.stderr).not.toMatch(/secret|private error/)
    }
    expect(send).toHaveBeenCalledTimes(3)
    expect(log).not.toHaveBeenCalled()
  } finally {
    await helper?.close()
  }
})

it("records Last Turn in the prompt's checkout independently of the shared project", async () => {
  const { project, git } = await checkout()
  const root = project.folderPath
  const id = crypto.randomUUID()
  const cwd = root + "-worktrees/" + id
  await ensureAgentCheckout(root, id, cwd)
  const deadline = vi.spyOn(AbortSignal, "timeout").mockReturnValue(new AbortController().signal)
  onTestFinished(() => deadline.mockRestore())

  writeFileSync(join(root, "shared"), "staged")
  await git("add", "shared")
  writeFileSync(join(root, "shared"), "pending")
  writeFileSync(join(cwd, "notes"), "draft\n")
  await Promise.all([recordTurnStart(root), recordTurnStart(cwd)])
  writeFileSync(join(root, "new"), "from parent")
  writeFileSync(join(cwd, "notes"), "draft\nfrom agent\n")

  const [parent, helper] = await Promise.all([gitDiff(root, "lastTurn"), gitDiff(cwd, "lastTurn")])
  expect(parent.files).toMatchObject([{ path: "new" }])
  expect(helper.files).toMatchObject([
    { path: "notes", oldText: "draft\n", newText: "draft\nfrom agent\n" }
  ])
  expect(await git("show", ":shared")).toBe("staged")
})
