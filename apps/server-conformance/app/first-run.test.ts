import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

import { fakeHarnessAuth } from "@codevisor/server/src/routes/harness-auth-test-support.js"
import type { CodevisorServerServices } from "@codevisor/server/src/server-context-types.js"
import {
  jsonRequest,
  listEvents,
  makeServices,
  run,
  startWithApp
} from "@codevisor/server/src/test-support.js"
import { Effect } from "effect"
import { describe, expect, it, vi } from "vitest"

import { shaped } from "./reading.js"
import { quietShell, setForTest, temporaryHome } from "./stand-in-server.js"
import { openSignInHosts } from "./stand-in-sign-ins.js"

const SOON = { timeout: 7_000, interval: 50 }
const DAY_MS = 86_400_000

const daysAgo = (days: number): string => new Date(Date.now() - days * DAY_MS).toISOString()

const harness = (id: string, state: "ready" | "unavailable") => ({
  id,
  name: id,
  symbolName: "terminal",
  source: "registry",
  launchKind: "npx",
  enabled: true,
  readiness: { state }
})

const newMachine = async (
  settings: Readonly<Record<string, string | undefined>> = { "first-run-projects": "pending" }
) => {
  const home = temporaryHome(homedir())
  setForTest("HOME", home)
  setForTest("CODEVISOR_WORKTREES_ROOT", join(home, "managed"))
  const scanned: Array<string> = []
  const chats: Array<{ sessionId: string; cwd: string; updatedAt: string }> = []
  const base = await makeServices("server-a")
  Object.assign(base.agents, {
    discoverHarnesses: Effect.succeed([
      harness("codex", "ready"),
      harness("claude-code", "ready"),
      harness("pi", "unavailable")
    ]),
    listAgentSessions: (id: string) =>
      Effect.sync(() => {
        scanned.push(id)
        return id === "codex" ? chats : []
      })
  })
  for (const [name, value] of Object.entries(settings))
    await run(base.services.db.setMachineSetting(name, value))

  const addChat = (folder: string, days: number): string => {
    const cwd = join(home, folder)
    mkdirSync(cwd, { recursive: true })
    chats.push({ sessionId: cwd, cwd, updatedAt: daysAgo(days) })
    return cwd
  }
  const start = (signIns: Partial<CodevisorServerServices> = {}) =>
    startWithApp({ ...base.services, ...signIns }, undefined, {
      firstRunProjects: {
        dataDirectory: join(home, "data"),
        homeDirectory: home,
        platform: process.platform,
        canReadFolder: () => Promise.resolve(true)
      }
    })
  const statuses = () =>
    listEvents(base.services)
      .filter((event) => event.kind === "firstRun.updated")
      .map((event) => event.payload)
  const projectFolders = async () =>
    (await run(base.services.db.listProjects))
      .map((project) => project.locations[0]?.folderPath ?? "")
      .toSorted()
  const setting = (name: string) => run(base.services.db.getMachineSetting(name))
  return { addChat, home, projectFolders, scanned, setting, start, statuses }
}

const statusOf = async (server: Awaited<ReturnType<typeof startWithApp>>) =>
  shaped<Record<string, unknown>>((await jsonRequest(server, "/v1/first-run")).body)

const finished = async (server: Awaited<ReturnType<typeof startWithApp>>) => {
  await vi.waitFor(
    async () => expect(await statusOf(server)).toMatchObject({ state: "done" }),
    SOON
  )
  return statusOf(server)
}

const answer = (server: Awaited<ReturnType<typeof startWithApp>>, path: string, body: unknown) =>
  jsonRequest(server, `/v1/first-run/${path}`, { method: "POST", body: JSON.stringify(body) })

describe("first launch", () => {
  it("adds folders with recent chats once and reports each step", async () => {
    const machine = await newMachine()
    const recent = machine.addChat("recent", 1)
    const older = machine.addChat("older", 3)
    machine.addChat("stale", 10)
    machine.addChat("", 1)
    machine.addChat("Library/things", 1)

    const server = await machine.start()
    const status = await finished(server)

    expect(status).toMatchObject({
      harnesses: [
        { id: "codex", name: "codex" },
        { id: "claude-code", name: "claude-code" }
      ],
      projects: [{ name: "older" }, { name: "recent" }]
    })
    expect(await machine.projectFolders()).toEqual([older, recent])
    expect(machine.scanned.toSorted()).toEqual(["claude-code", "codex"])
    expect(machine.statuses()).toHaveLength(5)
    expect(await machine.setting("first-run-projects")).toBe("done")
  })

  it("leaves an install that already ran untouched", async () => {
    const machine = await newMachine({ "first-run-projects": undefined })
    machine.addChat("recent", 1)

    const server = await machine.start()

    expect(await statusOf(server)).toEqual({ state: "notApplicable" })
    expect(await machine.projectFolders()).toEqual([])
    expect(machine.scanned).toEqual([])
  })

  it.runIf(process.platform === "darwin")("asks before it opens a personal folder", async () => {
    const machine = await newMachine()
    const recent = machine.addChat("recent", 1)
    const report = machine.addChat("Documents/report", 1)
    machine.addChat("Downloads/sample", 2)

    const server = await machine.start()
    const status = await finished(server)

    expect(await machine.projectFolders()).toEqual([recent])
    expect(status["folders"]).toEqual([
      {
        id: "documents",
        name: "Documents",
        path: join(machine.home, "Documents"),
        projects: ["report"]
      },
      {
        id: "downloads",
        name: "Downloads",
        path: join(machine.home, "Downloads"),
        projects: ["sample"]
      }
    ])

    expect(await answer(server, "folders/documents", { access: "maybe" })).toMatchObject({
      status: 400
    })
    expect(await answer(server, "folders/desktop", { access: "allow" })).toMatchObject({
      status: 404
    })
    expect(await answer(server, "folders/documents", { access: "allow" })).toMatchObject({
      status: 200
    })
    expect(await answer(server, "folders/downloads", { access: "decline" })).toMatchObject({
      status: 200
    })
    await vi.waitFor(async () => expect((await statusOf(server))["folders"]).toBeUndefined(), SOON)

    expect(await machine.projectFolders()).toEqual([report, recent].toSorted())
    expect(JSON.parse((await machine.setting("protected-folders")) ?? "{}")).toEqual({
      documents: "allowed",
      downloads: "declined"
    })
    const suggested = await jsonRequest(server, "/v1/projects/recommendations")
    expect(
      shaped<ReadonlyArray<{ path: string }>>(suggested.body).map((project) => project.path)
    ).toEqual(expect.not.arrayContaining([join(machine.home, "Downloads/sample")]))
  })

  it("keeps Claude's sign-in question until it is answered", async () => {
    const machine = await newMachine({
      "first-run-projects": undefined,
      "first-run-claude-code-login": JSON.stringify({ email: "me@example.com" })
    })
    const server = await machine.start()
    expect(await statusOf(server)).toMatchObject({ claudeCodeLogin: { email: "me@example.com" } })

    expect(await answer(server, "claude-code-login", { choice: "later" })).toMatchObject({
      status: 400
    })
    expect(await answer(server, "claude-code-login", { choice: "transfer" })).toMatchObject({
      status: 409
    })
    expect(
      (await answer(server, "claude-code-login", { choice: "notNow" })).body
    ).not.toHaveProperty("claudeCodeLogin")
    expect(await answer(server, "claude-code-login", { choice: "notNow" })).toMatchObject({
      status: 404
    })
  })

  it("offers to take over Claude Code's login and signs this machine out once it has", async () => {
    await openSignInHosts()
    const machine = await newMachine()
    setForTest("SHELL", quietShell(machine.home))
    const folder = join(machine.home, ".claude")
    const file = join(folder, ".credentials.json")
    mkdirSync(folder)
    const claudeAiOauth = {
      accessToken: "a",
      refreshToken: "r",
      expiresAt: Date.now() + DAY_MS,
      scopes: ["user:inference"]
    }
    writeFileSync(file, JSON.stringify({ claudeAiOauth, mcpOAuth: { kept: true } }))
    const oauthAccount = {
      accountUuid: "claude-1",
      organizationUuid: "org-1",
      emailAddress: "worker@example.com"
    }
    writeFileSync(join(machine.home, ".claude.json"), JSON.stringify({ oauthAccount }))

    const server = await machine.start({ auth: fakeHarnessAuth({}) })
    expect(await finished(server)).toMatchObject({
      claudeCodeLogin: { email: "worker@example.com" }
    })
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ claudeAiOauth })

    const answered = await answer(server, "claude-code-login", { choice: "transfer" })
    expect(answered.status).toBe(200)
    expect(answered.body).not.toHaveProperty("claudeCodeLogin")
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ mcpOAuth: { kept: true } })
    const listed = await jsonRequest(server, "/v1/harnesses/claude-code/shared-accounts", {
      method: "POST",
      body: `{"action":"list"}`
    })
    expect(listed.body).toMatchObject({
      accounts: [{ email: "worker@example.com", authState: "authenticated" }]
    })
    expect((await answer(server, "claude-code-login", { choice: "transfer" })).status).toBe(404)
  })
})
