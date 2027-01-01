import { execFileSync, spawn } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync
} from "node:fs"
import { join } from "node:path"

import { expect, it, vi } from "vitest"

import { done } from "../runner/codex-scripts.mjs"
import { expectPrivateFile } from "./private-file.js"
import { greeting, makeSandbox, PATIENCE, startSandbox } from "./stand-in-sandbox.js"
import { windowsEnvironment } from "./windows-stand-ins.js"

const REPOSITORY = "https://github.com/team/shop"
const codex = greeting({ "": [done()] })

const environment = (home: string) => ({
  ...(process.platform === "win32"
    ? windowsEnvironment(home, join(home, "bin"))
    : { PATH: "/usr/bin:/bin" }),
  HOME: home,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  GIT_ASKPASS: "/usr/bin/false"
})
const git = (home: string, folder: string, ...words: ReadonlyArray<string>) =>
  execFileSync(
    "git",
    ["-C", folder, "-c", "user.name=T", "-c", "user.email=t@example.invalid", ...words],
    { env: environment(home), stdio: ["ignore", "pipe", "pipe"] }
  )
    .toString()
    .trim()

const credential = (home: string, folder: string, url = REPOSITORY, action = "fill", more = "") =>
  new Promise<{ readonly isOk: boolean; readonly text: string }>((resolve) => {
    const child = spawn("git", ["credential", action], {
      cwd: folder,
      env: environment(home),
      stdio: ["pipe", "pipe", "ignore"]
    })
    let text = ""
    child.stdout.on("data", (part: Buffer) => (text += part.toString()))
    child.once("close", (code) => resolve({ isOk: code === 0, text }))
    child.stdin.end(`url=${url}\n${more}\n`)
  })

const pushedTo = (home: string, folder: string, remote: string): void => {
  git(home, folder, "init", "-q", "--bare", remote)
  git(home, folder, "remote", "set-url", "origin", remote)
}

const branchesSaved = (sandbox: Awaited<ReturnType<typeof makeSandbox>>) => {
  const saved: Array<unknown> = []
  let failures = 0
  sandbox.cloud.answers.unshift(({ method, path, body }) => {
    if (method !== "PUT" || !path.endsWith(`/sandboxes/${sandbox.project.sandboxId}/branch`))
      return undefined
    saved.push(body["branch"])
    return failures-- > 0 ? { status: 503, value: {} } : { value: {} }
  })
  return { saved, failNext: () => (failures = 1) }
}

it("signs Git in to the project's repository only, and never saves the token", async () => {
  const tokens = ["first-secret", "rotated-secret"]
  const sandbox = await makeSandbox({ codex, project: { repoUrl: REPOSITORY } })
  sandbox.cloud.answers.unshift(({ path, body }) => {
    if (!path.endsWith("/git-credential")) return undefined
    expect(body).toEqual({ projectId: sandbox.project.id, repoUrl: REPOSITORY })
    const gitToken = tokens.shift()
    return gitToken === undefined
      ? { status: 204, value: Buffer.alloc(0) }
      : { value: { gitToken } }
  })
  const { home, folder, data } = sandbox
  const preferences = join(home, "preferences")
  writeFileSync(preferences, "[user]\n  name = Sandbox Developer\n")
  git(home, folder, "config", "--global", "credential.helper", "store")
  git(home, folder, "config", "--local", "include.path", preferences)
  git(home, folder, "worktree", "add", "-q", join(home, "tree"))

  const machine = await sandbox.start()
  const first = await vi.waitFor(async () => {
    const answer = await credential(home, folder)
    expect(answer.isOk).toBe(true)
    return answer
  }, PATIENCE)
  expect(first.text).toContain("username=x-access-token\npassword=first-secret")
  expectPrivateFile(join(data, "git"))
  expect((await credential(home, folder, REPOSITORY, "approve", first.text)).isOk).toBe(true)
  expect(existsSync(join(home, ".git-credentials"))).toBe(false)
  expect((await credential(home, folder, "https://github.com/team/other")).isOk).toBe(false)
  expect((await credential(home, folder, "https://example.invalid/team/shop")).isOk).toBe(false)

  await machine.stop()
  expect((await credential(home, folder)).isOk).toBe(false)
  await sandbox.start()
  await vi.waitFor(
    async () =>
      expect((await credential(home, join(home, "tree"))).text).toContain(
        "password=rotated-secret"
      ),
    PATIENCE
  )
  expect((await credential(home, folder)).isOk).toBe(false)
  expect(git(home, folder, "config", "--get-urlmatch", "http.followRedirects", REPOSITORY)).toBe(
    "false"
  )
  expect(git(home, folder, "config", "--list")).not.toMatch(/secret|Authorization/i)
  expect(git(home, folder, "config", "--get-all", "user.name").split("\n")).toContain(
    "Sandbox Developer"
  )
  expect(readFileSync(join(folder, ".git/config"), "utf8").match(/github\.config/g)).toHaveLength(1)
})

it("remembers the branch once it was pushed, also under another name, and tries again after an outage", async () => {
  const sandbox = await startSandbox({ codex, project: { repoUrl: REPOSITORY } })
  const { home, folder } = sandbox
  const { saved, failNext } = branchesSaved(sandbox)
  pushedTo(home, folder, join(home, "origin.git"))
  const chat = sandbox.chats.newChat()
  const talk = () => sandbox.prompt(chat, "hello")
  await sandbox.send(chat, chat.start)
  git(home, folder, "checkout", "-q", "-b", "unpushed")
  await talk()
  await new Promise((resolve) => setTimeout(resolve, 1500))
  expect(saved).toEqual([])

  failNext()
  git(home, folder, "push", "-q", "-u", "origin", "unpushed:shared-name")
  await talk()
  await vi.waitFor(() => expect(saved).toEqual(["shared-name", "shared-name"]), {
    timeout: 30_000,
    interval: 50
  })
  await talk()
  await new Promise((resolve) => setTimeout(resolve, 1500))
  expect(saved).toHaveLength(2)
})

it("leaves a checkout that belongs to something else untouched", async () => {
  const sandbox = await makeSandbox({ codex, project: { repoUrl: REPOSITORY } })
  const { home, folder } = sandbox
  const outside = join(home, "outside")
  mkdirSync(outside)
  const local = join(folder, ".git/config")
  if (process.platform === "win32") {
    const moved = join(outside, "git")
    renameSync(join(folder, ".git"), moved)
    symlinkSync(moved, join(folder, ".git"), "junction")
  } else {
    writeFileSync(join(outside, "config"), readFileSync(local))
    execFileSync("/bin/ln", ["-sf", join(outside, "config"), local])
  }
  const machine = await sandbox.start()
  await vi.waitFor(
    () => expect(machine.output()).toContain("Could not configure GitHub authentication"),
    PATIENCE
  )
  expect(
    readFileSync(process.platform === "win32" ? local : join(outside, "config"), "utf8")
  ).not.toContain("github.config")
})
