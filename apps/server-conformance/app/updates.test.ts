import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { bodyId, jsonRequest } from "@codevisor/server/src/test-support.js"
import { Effect } from "effect"
import { describe, expect, it, onTestFinished, vi } from "vitest"

import { shaped } from "./reading.js"
import { startWithStandIns, temporaryHome, type StandInServer } from "./stand-in-server.js"
import { failed, offered, openStandInUpdater, type Asked } from "./stand-in-updater.js"

const SLOW = { timeout: 20_000, interval: 50 }
const VERSION = "99.2.0"

const post = (body?: unknown): RequestInit => ({
  method: "POST",
  ...(body === undefined ? {} : { body: JSON.stringify(body) })
})

const seen = async ({ server }: StandInServer, path: string): Promise<unknown> =>
  (await jsonRequest(server, path)).body

const withClaude = async (others: ReadonlyArray<string> = []): Promise<StandInServer> => {
  const stand = await startWithStandIns(["claude", ...others], {}, {})
  const harness = {
    id: "claude-code",
    name: "Claude Code",
    readiness: { state: "ready", path: join(stand.home, ".local/bin/claude"), version: "99.0.0" }
  }
  const additional = others.map((id) => ({
    id,
    name: id,
    readiness: { state: "ready", path: join(stand.home, ".local/bin", id), version: "99.0.0" }
  }))
  Object.assign(stand.agents, { discoverHarnesses: Effect.succeed([harness, ...additional]) })
  return stand
}

const openChat = async ({ server, home }: StandInServer, harnessId: string): Promise<string> => {
  const folderPath = join(home, harnessId)
  mkdirSync(folderPath)
  const projectId = bodyId(await jsonRequest(server, "/v1/projects", post({ folderPath })))
  const made = await jsonRequest(
    server,
    "/v1/sessions",
    post({ projectId, harnessId, title: harnessId })
  )
  expect(made).toMatchObject({ status: 201 })
  return bodyId(made)
}

const prompt = ({ server }: StandInServer, chat: string, text: string) =>
  jsonRequest(server, `/v1/sessions/${chat}/prompt`, post({ text }))

const installRuntime = (root: string, version: string): string => {
  mkdirSync(join(root, "bin"), { recursive: true })
  writeFileSync(join(root, "VERSION"), version)
  const program = join(root, "bin/codevisor-server")
  writeFileSync(program, "#!/bin/sh\nexit 1\n")
  chmodSync(program, 0o755)
  return program
}

describe("agent updates", () => {
  it("pauses that agent's chats, runs its updater, then continues them", async () => {
    const stand = await withClaude()
    const { server, home, agents } = stand
    const chat = await openChat(stand, "claude-code")
    const other = await openChat(stand, "codex")
    await prompt(stand, chat, "prompt until cancelled")
    await vi.waitFor(() => expect(agents.prompts).toHaveLength(1), SLOW)

    const started = await jsonRequest(server, "/v1/harnesses/claude-code/update", post())
    expect(started).toMatchObject({
      status: 202,
      body: { accepted: true, queued: false, lifecycle: { phase: "updating" } }
    })
    await vi.waitFor(
      async () =>
        expect(await seen(stand, "/v1/updates/run")).toMatchObject({
          state: "updating",
          currentHarnessId: "claude-code"
        }),
      SLOW
    )
    expect(await seen(stand, "/v1/restart/drain")).toMatchObject({
      state: "drained",
      harnessIds: ["claude-code"],
      harnessNames: { "claude-code": "Claude Code" },
      pausedSessionIds: [chat]
    })
    expect((await prompt(stand, chat, "held back")).status).toBe(409)
    expect((await prompt(stand, other, "still welcome")).status).toBe(202)

    writeFileSync(join(home, "claude-may-update"), "yes")
    await vi.waitFor(
      async () => expect(await seen(stand, "/v1/updates/run")).toMatchObject({ state: "idle" }),
      SLOW
    )
    expect(readFileSync(join(home, "claude-version"), "utf8")).toBe("99.1.0")
    await vi.waitFor(() => expect(agents.prompts).toHaveLength(3), SLOW)
    expect(await seen(stand, "/v1/restart/drain")).toMatchObject({
      state: "idle",
      pausedSessionIds: []
    })
  })

  it("releases a prepared harness when a joining server update is unavailable", async () => {
    const stand = await withClaude(["codex"])
    const { server, home } = stand
    const harnesses = async () =>
      shaped<ReadonlyArray<{ id: string }>>(await seen(stand, "/v1/harnesses?include=lifecycle"))
    try {
      expect((await jsonRequest(server, "/v1/harnesses/claude-code/update", post())).status).toBe(
        202
      )
      await vi.waitFor(
        async () =>
          expect(await seen(stand, "/v1/updates/run")).toMatchObject({
            state: "updating",
            currentHarnessId: "claude-code"
          }),
        SLOW
      )
      const request = post({ harnessIds: ["codex"], serverChannel: "stable" })
      expect((await jsonRequest(server, "/v1/updates/run", request)).status).toBe(409)
      const codex = (await harnesses()).find((harness) => harness.id === "codex")
      expect(codex).toBeDefined()
      expect(codex).not.toHaveProperty("lifecycle")
    } finally {
      writeFileSync(join(home, "claude-may-update"), "yes")
    }
    await vi.waitFor(
      async () => expect(await seen(stand, "/v1/updates/run")).toMatchObject({ state: "idle" }),
      SLOW
    )
  })

  it("lets the chats continue when the updater fails", async () => {
    const stand = await withClaude()
    const { server, home, agents } = stand
    const chat = await openChat(stand, "claude-code")
    await prompt(stand, chat, "prompt until cancelled")
    await vi.waitFor(() => expect(agents.prompts).toHaveLength(1), SLOW)
    expect(
      (
        await jsonRequest(
          server,
          "/v1/updates/run",
          post({ harnessIds: ["claude-code", "claude-code"] })
        )
      ).body
    ).toMatchObject({ run: { state: "pausing", harnessIds: ["claude-code"] } })

    writeFileSync(join(home, "claude-may-update"), "no")
    await vi.waitFor(
      async () => expect(await seen(stand, "/v1/updates/run")).toMatchObject({ state: "idle" }),
      SLOW
    )
    await vi.waitFor(() => expect(agents.prompts).toHaveLength(2), SLOW)
    expect(
      (await jsonRequest(server, "/v1/updates/run", post({ harnessIds: ["nonsense"] }))).status
    ).toBe(409)
  })
})

const boot = async (fetched: (staged: string) => object) => {
  const home = temporaryHome()
  const root = join(home, "installed")
  const program = installRuntime(root, "1.0.0")
  const asked: Array<Asked> = []
  const updater = await openStandInUpdater(home, async (question) => {
    asked.push(question)
    if (question.what === "check") return offered("offered", VERSION, 42)
    return question.what === "fetch" ? fetched(`${root}.fetched/build-42`) : {}
  })
  onTestFinished(updater.quit)
  const stand = await startWithStandIns([], {
    version: "1.0.0",
    buildNumber: 41,
    updater: { program, serveArgs: ["--port", "1234"], ...updater.settings }
  })
  const given = (what: string) => asked.find((question) => question.what === what)?.given
  return { stand, root, given }
}

describe.skipIf(process.platform === "win32")("server updates without an app", () => {
  it("fetches the newer version, leaves the change to the guard and ends", async () => {
    const { stand, root, given } = await boot((staged) => offered("ready", VERSION, 42, staged))
    expect(await seen(stand, "/v1/update?refresh=1")).toMatchObject({
      currentVersion: "1.0.0",
      currentBuildNumber: 41,
      latestVersion: VERSION,
      latestBuildNumber: 42,
      updateAvailable: true
    })
    expect(given("check")).toMatchObject({
      feeds: ["https://updates.codevisor.dev/blood/stable.json"],
      key: "a made-up key",
      system: expect.stringMatching(/^(darwin|linux)-(x64|arm64)-server$/),
      build: 41,
      folder: `${root}.fetched`
    })

    expect(await jsonRequest(stand.server, "/v1/update/apply", post())).toMatchObject({
      status: 202,
      body: { accepted: true, targetVersion: VERSION }
    })
    await vi.waitFor(() => expect(given("prepare")).toBeDefined(), SLOW)
    expect(given("prepare")).toMatchObject({
      old_build: 41,
      new_build: 42,
      place: { folder: { path: root } },
      staged: `${root}.fetched/build-42`,
      kept: `${root}.previous`,
      runs: {
        program: {
          path: "bin/codevisor-server",
          args: ["serve", "--port", "1234"],
          log: join(stand.data, "logs/server.log")
        }
      },
      state: "waiting_for_exit"
    })
    await vi.waitFor(() => expect(jsonRequest(stand.server, "/v1/health")).rejects.toThrow(), SLOW)
  })

  it("goes on with the installed server when the download isn't ours", async () => {
    const { stand, given } = await boot(() => failed("not_genuine"))
    await jsonRequest(stand.server, "/v1/update/apply", post())
    await vi.waitFor(
      async () =>
        expect(await seen(stand, "/v1/update")).toMatchObject({
          lastApply: {
            state: "failed",
            message: expect.stringContaining("didn't arrive as Codevisor published it")
          }
        }),
      SLOW
    )
    expect(given("prepare")).toBeUndefined()
    await vi.waitFor(
      async () => expect(await seen(stand, "/v1/updates/run")).toMatchObject({ state: "idle" }),
      SLOW
    )
  })
})
