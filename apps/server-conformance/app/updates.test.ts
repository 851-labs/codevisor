import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"

import { bodyId, jsonRequest } from "@codevisor/server/src/test-support.js"
import { Effect } from "effect"
import { describe, expect, it, onTestFinished, vi } from "vitest"

import { portOf, shaped } from "./reading.js"
import { startWithStandIns, temporaryHome, type StandInServer } from "./stand-in-server.js"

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

const serveFiles = async (
  files: Readonly<Record<string, () => Buffer | string>>
): Promise<string> => {
  const site = createServer((request, response) => {
    const file = files[request.url ?? ""]
    if (file === undefined) response.writeHead(404).end()
    else response.end(file())
  })
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve))
  onTestFinished(() => {
    site.closeAllConnections()
    site.close()
  })
  return `http://127.0.0.1:${portOf(site)}`
}

const installRuntime = (root: string, version: string, script: string): string => {
  mkdirSync(join(root, "bin"), { recursive: true })
  writeFileSync(join(root, "VERSION"), version)
  const program = join(root, "bin/codevisor-server")
  writeFileSync(program, `#!/bin/sh\n${script}\n`)
  chmodSync(program, 0o755)
  return program
}

const releaseSite = async (
  home: string,
  checksum: (archive: Buffer) => string
): Promise<string> => {
  const next = join(home, "next")
  installRuntime(next, VERSION, `printf '%s\\n' "$@" > "${home}/started"; echo "up again"`)
  execFileSync("tar", ["-czf", join(home, "next.tar.gz"), "-C", next, "."])
  const archive = readFileSync(join(home, "next.tar.gz"))
  const target = { archiveURL: "", checksumURL: "" }
  const base = await serveFiles({
    "/stable.json": () =>
      JSON.stringify({
        version: VERSION,
        buildNumber: 42,
        targets: {
          "darwin-arm64": target,
          "darwin-x64": target,
          "linux-x64": target,
          "linux-arm64": target,
          "windows-x64": target
        }
      }),
    "/server.tar.gz": () => archive,
    "/server.tar.gz.sha256": () => `${checksum(archive)}  server.tar.gz\n`
  })
  target.archiveURL = `${base}/server.tar.gz`
  target.checksumURL = `${base}/server.tar.gz.sha256`
  return base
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

const boot = async (checksum: (archive: Buffer) => string) => {
  const home = temporaryHome()
  const root = join(home, "installed")
  const program = installRuntime(root, "1.0.0", "exit 1")
  const manifestBaseUrl = await releaseSite(home, checksum)
  const stand = await startWithStandIns([], {
    version: "1.0.0",
    updater: { program, serveArgs: ["--port", "1234"], manifestBaseUrl }
  })
  return { stand, home, root }
}

it.runIf(process.platform === "win32")("refuses an unofficial Windows archive", async () => {
  const { stand, root } = await boot((archive) =>
    createHash("sha256").update(archive).digest("hex")
  )
  expect(await seen(stand, "/v1/update?refresh=1")).toMatchObject({
    currentVersion: "1.0.0",
    latestVersion: "1.0.0",
    updateAvailable: false
  })
  expect(readFileSync(join(root, "VERSION"), "utf8")).toBe("1.0.0")
})

describe.skipIf(process.platform === "win32")("server updates without an app", () => {
  it("downloads, checks and swaps in the release, then starts it", async () => {
    const { stand, home, root } = await boot((archive) =>
      createHash("sha256").update(archive).digest("hex")
    )
    expect(await seen(stand, "/v1/update?refresh=1")).toMatchObject({
      currentVersion: "1.0.0",
      latestVersion: VERSION,
      updateAvailable: true
    })

    expect(await jsonRequest(stand.server, "/v1/update/apply", post())).toMatchObject({
      status: 202,
      body: { accepted: true, targetVersion: VERSION }
    })
    await vi.waitFor(
      () => expect(readFileSync(join(home, "started"), "utf8")).toBe("serve\n--port\n1234\n"),
      SLOW
    )
    await vi.waitFor(
      () =>
        expect(readFileSync(join(stand.data, "logs/server.log"), "utf8")).toContain("up again\n"),
      SLOW
    )
    expect(readFileSync(join(root, "VERSION"), "utf8")).toBe(VERSION)
    expect(existsSync(`${root}.previous`)).toBe(false)
  })

  it("keeps the installed server when the download is damaged", async () => {
    const { stand, root } = await boot(() => "0".repeat(64))
    await jsonRequest(stand.server, "/v1/update/apply", post())
    await vi.waitFor(
      async () =>
        expect(await seen(stand, "/v1/update")).toMatchObject({
          lastApply: { state: "failed", message: expect.stringContaining("Checksum mismatch") }
        }),
      SLOW
    )
    expect(readFileSync(join(root, "VERSION"), "utf8")).toBe("1.0.0")
    await vi.waitFor(
      async () => expect(await seen(stand, "/v1/updates/run")).toMatchObject({ state: "idle" }),
      SLOW
    )
  })
})
