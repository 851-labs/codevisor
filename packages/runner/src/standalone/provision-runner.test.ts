import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { HealthResponse, ServerInfo } from "@codevisor/api"
import { toBase64Url } from "@codevisor/cloud-crypto"
import { sealForDevices } from "@codevisor/cloud-crypto/sealed-package"
import { pushedBranch, runGit } from "@codevisor/worktrees"
import { Schema } from "effect"
import { expect, it, onTestFinished } from "vitest"

import { idleRuntime } from "../test-support.js"
import { ensureAgentCheckout } from "./agent-checkout.js"
import { archiveBranch } from "./branch-sync.js"
import { managedProject } from "./managed-project.js"
import { gitIdentity, restoreLegacyWork } from "./managed-work.js"
import { provisionRunner } from "./provision-runner.js"
import { readStandaloneConfig } from "./standalone-config.js"

const directory = () => {
  const path = mkdtempSync(join(tmpdir(), "managed-runner-"))
  onTestFinished(() => rmSync(path, { recursive: true, force: true }))
  return path
}

const host = "https://cloud.example.test"
const enroll = JSON.stringify({
  inviteCode:
    "cvi1." + toBase64Url(new TextEncoder().encode(host)) + ".a-long-single-use-invitation-token",
  sandboxId: "sandbox",
  name: "Sandbox"
})
const setup = {
  chatKey: toBase64Url(new Uint8Array(32)),
  credentialId: "credential",
  accountId: "shared-account",
  projectId: "project",
  projectName: "Scratch",
  createdAt: "2026-12-21T12:00:00.000Z"
}
const cloud = (data: unknown) => async (input: RequestInfo | URL, init?: RequestInit) => {
  switch (input) {
    case host + "/api/machine/invites/redeem":
      return Response.json({ key: "machine-key" })
    case host + "/.well-known/codevisor":
      return new Response("", { status: 404 })
    case host + "/api/machine/sandboxes/sandbox/runner-setup":
      expect(new Headers(init?.headers).get("x-api-key")).toBe("machine-key")
      expect(init?.redirect).toBe("error")
      return Response.json(data)
    default:
      throw Error("Unexpected request")
  }
}

const legacyWork = async (folder: string) => {
  const ref = "refs/codevisor/archived/saved-work"
  const git = (...args: string[]) => runGit("legacy-work", args, folder, gitIdentity())
  const head = await git("rev-parse", "HEAD")
  await git("add", "-A")
  const snapshot = await git("commit-tree", await git("write-tree"), "-p", head, "-m", "saved")
  await git("update-ref", ref, snapshot)
  const file = join(folder, ".git", "saved-work.bundle")
  await git("bundle", "create", file, ref)
  return { branch: "main", head, snapshot, bundle: readFileSync(file).toString("base64") }
}

it("reads legacy work from a trusted device and refuses requests to save files", async () => {
  const home = directory()
  const replacement = directory()
  await provisionRunner(home, enroll, cloud(setup), home)
  await provisionRunner(replacement, enroll, cloud(setup), replacement)
  const target = readStandaloneConfig(replacement)
  const source = readStandaloneConfig(home)
  writeFileSync(join(source.project!.folderPath, "note.txt"), "unfinished work")
  const work = await legacyWork(source.project!.folderPath)
  const plain = JSON.stringify({
    format: 1,
    sandboxId: "sandbox",
    work
  })
  const recipients = [{ deviceId: target.deviceId, publicKey: target.publicKey }]
  const sealed = JSON.stringify(
    sealForDevices(source.secretKey, recipients, new TextEncoder().encode(plain))
  )
  const send = async (url: RequestInfo | URL, init?: RequestInit) => {
    if (url === host + "/.well-known/codevisor") return new Response("", { status: 404 })
    expect(init?.method).toBe("POST")
    expect(init?.redirect).toBe("error")
    expect(url).toBe(host + "/api/machine/sandbox-archives/sandbox/claim")
    return Response.json({ sealed })
  }
  await expect(
    restoreLegacyWork(home, JSON.stringify({ sandboxId: "sandbox", recipients }), send)
  ).rejects.toThrow("archivedId")
  await restoreLegacyWork(
    replacement,
    JSON.stringify({ sandboxId: "sandbox", archivedId: "sandbox" }),
    send
  )
  expect(readFileSync(join(target.project!.folderPath, "note.txt"), "utf8")).toBe("unfinished work")
})

it("only remembers a branch that was pushed, even with a different upstream name", async () => {
  const home = directory()
  const remote = directory()
  await provisionRunner(home, enroll, cloud(setup), home)
  const folder = readStandaloneConfig(home).project!.folderPath
  expect(await archiveBranch(folder, false)).toBeUndefined()
  await runGit("init", ["init", "--bare"], remote)
  await runGit("remote", ["remote", "add", "origin", remote], folder)
  expect(await pushedBranch(folder)).toBeUndefined()
  expect(await archiveBranch(folder, true)).toBeUndefined()
  await runGit("push", ["push", "-u", "origin", "HEAD:refs/heads/feature/one"], folder)
  expect(await archiveBranch(folder, true)).toBe("feature/one")
  await runGit("local commit", ["commit", "--allow-empty", "-m", "local"], folder, gitIdentity())
  expect(await archiveBranch(folder, true)).toBe("feature/one")
  writeFileSync(join(folder, "private"), "unsaved")
  expect(await archiveBranch(folder, true)).toBe("feature/one")
  expect(await pushedBranch(folder)).toBe("feature/one")
  await runGit("checkout", ["checkout", "--detach"], folder)
  expect(await pushedBranch(folder)).toBeUndefined()
})

it("answers native connection and migration probes before opening the project", async () => {
  const home = directory()
  const dataDir = join(home, "runner-data")
  mkdirSync(join(home, "runner"))
  const version = "0.1.121-alpha.42"
  writeFileSync(join(home, "runner", "VERSION"), version + "\n")
  await provisionRunner(dataDir, enroll, cloud(setup), home)
  const config = readStandaloneConfig(dataDir)
  const managed = managedProject(
    config.project!,
    idleRuntime(),
    { api: () => host, apiKey: config.apiKey, keyFor: () => config.chatKey },
    dataDir,
    config
  )
  const info = await managed.discover(new URL(host + "/v1/info"))
  expect(Schema.decodeUnknownSync(ServerInfo)(info)).toMatchObject({
    id: config.deviceId,
    name: "Sandbox",
    kind: "remote",
    version,
    platform: process.platform,
    bindHost: "127.0.0.1"
  })
  expect(info).toMatchObject({ cloudDeviceId: config.deviceId })
  const health = await managed.discover(new URL(host + "/v1/health"))
  expect(Schema.decodeUnknownSync(HealthResponse)(health)).toEqual({
    ok: true,
    version,
    database: "ready"
  })
})

it("provisions a private project and gets Codex tokens on demand", async () => {
  const home = directory()
  const dataDir = join(home, "data")
  await provisionRunner(dataDir, enroll, cloud({ ...setup, gitToken: "temporary-token" }), home)
  const config = readStandaloneConfig(dataDir)
  expect(config.project?.harnessId).toBe("codex")
  const path = join(dataDir, "runner.json")
  expect(statSync(path).mode & 0o777).toBe(0o600)
  expect(readFileSync(path, "utf8")).not.toMatch(/temporary-token|single-use-invitation/)
  const { harnessId: _legacy, ...legacy } = config.project!
  const project = { ...legacy, repoUrl: "https://github.com/Acme/Hello-World.git" }
  expect(statSync(project.folderPath).isDirectory()).toBe(true)
  const requested: Array<RequestInit["body"]> = []
  const managed = managedProject(
    project,
    idleRuntime(),
    {
      api: () => host,
      apiKey: config.apiKey,
      keyFor: () => config.chatKey,
      fetch: async (url, init) => {
        expect(url).toBe(host + "/api/machine/sandbox-credentials/credential/token")
        expect(new Headers(init?.headers).get("x-api-key")).toBe("machine-key")
        requested.push(init?.body)
        return Response.json({
          harnessId: "codex",
          organizationId: "org",
          accessToken: "short-" + String(requested.length)
        })
      }
    },
    dataDir,
    config
  )
  const projects = await managed.discover(new URL(host + "/v1/projects"))
  expect(projects).toMatchObject([
    {
      id: "project",
      repoKey: "github.com/acme/hello-world",
      locations: [{ folderPath: project.folderPath }]
    }
  ])
  const account = await managed.account({ cwd: project.folderPath, harnessId: "codex" })
  expect(await account.oauth?.token()).toEqual({ accessToken: "short-1", accountId: "org" })
  expect(await account.oauth?.token("short-1")).toEqual({
    accessToken: "short-2",
    accountId: "org"
  })
  expect(requested).toEqual(["{}", JSON.stringify({ rejected: "short-1" })])
  expect(readFileSync(path, "utf8")).not.toContain("short-")
  expect(() =>
    managed.validateOpen({ session: { projectId: "other", harnessId: "codex" } })
  ).toThrow("project")
  await expect(managed.account({ cwd: project.folderPath, harnessId: "other" })).rejects.toThrow(
    "sandbox"
  )
})

it("keeps the primary Claude Code sign-in and rejects unknown harnesses before checkout", async () => {
  const home = directory()
  await expect(
    provisionRunner(home, enroll, cloud({ ...setup, harnessId: "unknown" }), home)
  ).rejects.toThrow("Invalid runner setup")

  const harnessId = "claude-code"
  await provisionRunner(home, enroll, cloud({ ...setup, harnessId }), home)
  expect(readStandaloneConfig(home).project).toMatchObject({
    harnessId,
    accountId: setup.accountId,
    credentialId: setup.credentialId
  })
})

it("rejects malformed keys and Git remotes outside GitHub before checkout", async () => {
  const home = directory()
  await expect(
    provisionRunner(home, enroll, cloud({ ...setup, chatKey: "aaaa" }), home)
  ).rejects.toThrow("chat key")
  await expect(
    provisionRunner(
      home,
      enroll,
      cloud({ ...setup, repoUrl: "https://github.com@example.test/org/repo", gitToken: "git" }),
      home
    )
  ).rejects.toThrow("repository")
})

it("preserves a Claude agent's worktree across starts without requiring a push for archiving", async () => {
  const home = directory()
  await provisionRunner(home, enroll, cloud(setup), home)
  const root = readStandaloneConfig(home).project!.folderPath
  const id = crypto.randomUUID()
  const cwd = root + "-worktrees/" + id
  writeFileSync(join(root, "uncommitted"), "shared")
  await ensureAgentCheckout(root, id, root)
  expect(readFileSync(join(root, "uncommitted"), "utf8")).toBe("shared")
  await expect(ensureAgentCheckout(root, id, home)).rejects.toThrow("checkout")
  await ensureAgentCheckout(root, id, cwd)
  expect(await runGit("status", ["status", "--porcelain"], cwd)).toBe("")
  expect(await runGit("branch", ["branch", "--show-current"], cwd)).toBe("codevisor/agent-" + id)
  writeFileSync(join(cwd, "changes"), "isolated")
  await ensureAgentCheckout(root, id, cwd)
  expect(readFileSync(join(cwd, "changes"), "utf8")).toBe("isolated")
  expect(await archiveBranch(root, false)).toBeUndefined()
})
