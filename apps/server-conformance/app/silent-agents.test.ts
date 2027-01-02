import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { expect, onTestFinished, test, vi } from "vitest"

import { putCodexIn } from "../compare/stand-in-codex.mjs"
import { shaped } from "./reading.js"
import { freePort, homeWithTmp, patience, ready, serve, stopServer } from "./served.js"

const CHAT = "00000000-0000-4000-8000-00000000000a"
const SILENCE_MS = 1_500
const NEVER_ANSWERS = `#!/bin/sh
case "$1" in app-server) echo started >> "$HOME/starts";; esac
trap "" TERM
while :; do sleep 1; done
`

interface Harness {
  readonly id: string
  readonly enabled: boolean
  readonly silentSince?: string
}

interface Capabilities {
  readonly harnesses: ReadonlyArray<{
    readonly harness: Harness
    readonly configOptions: ReadonlyArray<unknown>
    readonly inspectionFailed?: boolean
  }>
}

interface Transcript {
  readonly items: ReadonlyArray<{ readonly stopDetail?: string; readonly retryable?: boolean }>
}

const open = async (silenceMs = SILENCE_MS) => {
  const home = homeWithTmp()
  putCodexIn(home)
  mkdirSync(join(home, "project"))
  const served = serve(home, ["--preferred-port", String(await freePort())], {
    PATH: `${join(home, "bin")}:/usr/bin:/bin`,
    SHELL: join(home, "bin/shell"),
    CODEVISOR_AGENT_SILENCE_MS: String(silenceMs)
  })
  const url = await ready(home, served)
  const ask = async (path: string, body?: object): Promise<unknown> => {
    const response = await fetch(`${url}${path}`, {
      ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
      headers: { "content-type": "application/json" }
    })
    return response.json()
  }
  const codex = async () => {
    const answer = shaped<Capabilities>(await ask("/v1/capabilities?harnessId=codex&check=now"))
    return answer.harnesses.find(({ harness }) => harness.id === "codex")
  }
  const program = join(home, "bin/codex")
  const replaceCodex = (script: string) => {
    renameSync(program, `${program}.answers`)
    writeFileSync(program, script, { mode: 0o755 })
  }
  const bringCodexBack = () => renameSync(`${program}.answers`, program)
  const waiting = () =>
    execFileSync("/bin/ps", ["-axo", "command"], { encoding: "utf8" })
      .split("\n")
      .filter((line) => line.includes(`${program} app-server`)).length
  const row = async () =>
    shaped<ReadonlyArray<Harness>>(await ask("/v1/harnesses")).find(({ id }) => id === "codex")
  const starts = () => {
    const log = join(home, "starts")
    return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").length : 0
  }
  const stop = () => stopServer(served, url, "SIGTERM")
  return { ask, bringCodexBack, codex, home, replaceCodex, row, starts, stop, waiting }
}

const highest = (count: () => number) => {
  let most = 0
  const timer = setInterval(() => (most = Math.max(most, count())), 50)
  onTestFinished(() => clearInterval(timer))
  return () => most
}

test.skipIf(process.platform === "win32")(
  "starts an agent that never answers once at a time, ends it, and then leaves it alone",
  async () => {
    const { ask, bringCodexBack, codex, home, replaceCodex, row, starts, waiting } = await open()
    await ask("/v1/harnesses/auth/refresh", {})
    await ask("/v1/projects", { id: "project", folderPath: join(home, "project") })
    expect((await codex())?.configOptions).not.toEqual([])
    await vi.waitFor(() => expect(waiting()).toBe(0), patience)

    replaceCodex(NEVER_ANSWERS)
    const most = highest(waiting)
    const looks = await Promise.all(Array.from({ length: 6 }, codex))
    expect(looks.every((look) => look?.inspectionFailed === true)).toBe(true)
    await vi.waitFor(async () => expect(await row()).toHaveProperty("silentSince"), patience)
    await vi.waitFor(() => expect(waiting()).toBe(0), patience)
    expect(most()).toBe(1)

    const before = starts()
    await Promise.all(Array.from({ length: 6 }, codex))
    expect(starts()).toBe(before)
    expect(await row()).toMatchObject({ enabled: true })

    await ask("/v1/sessions", {
      id: CHAT,
      projectId: "project",
      harnessId: "codex",
      deferAgentSession: true
    })
    await ask(`/v1/sessions/${CHAT}/prompt`, { text: "hello" })
    await vi.waitFor(async () => {
      const { items } = shaped<Transcript>(await ask(`/v1/sessions/${CHAT}/transcript`))
      expect(items.at(-1)?.stopDetail).toContain("Codex doesn’t answer.")
    }, patience)
    expect(starts()).toBe(before + 1)
    await vi.waitFor(() => expect(waiting()).toBe(0), patience)

    bringCodexBack()
    expect(await ask("/v1/harnesses/codex/retry", {})).not.toHaveProperty("silentSince")
    expect((await codex())?.configOptions).not.toEqual([])
  },
  120_000
)

const CLAUDE_FALLS_SILENT = `#!/bin/sh
case "$1" in
  --version) echo "2.1.300 (Claude Code)"; exit;;
  auth) echo '{"loggedIn":true,"authMethod":"claude.ai"}'; exit;;
esac
echo started >> "$HOME/claude-starts"
trap "" TERM
while :; do sleep 1; done
`

test.skipIf(process.platform === "win32")(
  "says in the chat that Claude doesn't answer, and then leaves it alone",
  async () => {
    const { ask, home } = await open()
    writeFileSync(join(home, "bin/claude"), CLAUDE_FALLS_SILENT, { mode: 0o755 })
    const accounts = "/v1/harnesses/claude-code/accounts"
    const { id: account } = shaped<Harness>(await ask(accounts, { label: "Test" }))
    await ask(`${accounts}/${account}/auth/probe`, {})
    await ask(`${accounts}/${account}/activate`, {})
    await ask("/v1/projects", { id: "project", folderPath: join(home, "project") })
    await ask("/v1/sessions", { id: CHAT, projectId: "project", harnessId: "claude-code" })
    await ask(`/v1/sessions/${CHAT}/prompt`, { text: "hello" })
    await vi.waitFor(async () => {
      const { items } = shaped<Transcript>(await ask(`/v1/sessions/${CHAT}/transcript`))
      expect(items.at(-1)?.stopDetail).toMatch(/hasn’t answered|doesn’t answer/)
    }, patience)

    const rows = shaped<ReadonlyArray<Harness>>(await ask("/v1/harnesses"))
    expect(rows.find(({ id }) => id === "claude-code")).toMatchObject({
      enabled: true,
      silentSince: expect.any(String)
    })
    const starts = () => readFileSync(join(home, "claude-starts"), "utf8").trim().split("\n").length
    const before = starts()
    await ask("/v1/capabilities?harnessId=claude-code&check=now")
    expect(starts()).toBe(before)
  },
  120_000
)

test.skipIf(process.platform === "win32")(
  "leaves no silent agent behind when the server stops",
  async () => {
    const { ask, codex, replaceCodex, stop, waiting } = await open(60_000)
    await ask("/v1/harnesses/auth/refresh", {})
    replaceCodex(NEVER_ANSWERS)
    const look = codex().catch(() => undefined)
    await vi.waitFor(() => expect(waiting()).toBe(1), patience)

    await stop()
    await look
    await vi.waitFor(() => expect(waiting()).toBe(0), patience)
  },
  60_000
)
