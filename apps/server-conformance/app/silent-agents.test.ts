import { execFileSync } from "node:child_process"
import { mkdirSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

import { expect, onTestFinished, test, vi } from "vitest"

import { putCodexIn } from "../compare/stand-in-codex.mjs"
import { shaped } from "./reading.js"
import { freePort, homeWithTmp, patience, ready, serve } from "./served.js"

const CHAT = "00000000-0000-4000-8000-00000000000a"
const SILENCE_MS = 1_500
const NEVER_ANSWERS = '#!/bin/sh\ntrap "" TERM\nwhile :; do sleep 1; done\n'

interface Capabilities {
  readonly harnesses: ReadonlyArray<{
    readonly harness: { readonly id: string }
    readonly configOptions: ReadonlyArray<unknown>
    readonly inspectionFailed?: boolean
  }>
}

const open = async () => {
  const home = homeWithTmp()
  putCodexIn(home)
  mkdirSync(join(home, "project"))
  const url = await ready(
    home,
    serve(home, ["--preferred-port", String(await freePort())], {
      PATH: `${join(home, "bin")}:/usr/bin:/bin`,
      CODEVISOR_AGENT_SILENCE_MS: String(SILENCE_MS)
    })
  )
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
  return { ask, bringCodexBack, codex, home, replaceCodex, waiting }
}

const highest = (count: () => number) => {
  let most = 0
  const timer = setInterval(() => (most = Math.max(most, count())), 50)
  onTestFinished(() => clearInterval(timer))
  return () => most
}

test.skipIf(process.platform === "win32")(
  "starts an agent that never answers once at a time, and ends it",
  async () => {
    const { ask, bringCodexBack, codex, home, replaceCodex, waiting } = await open()
    await ask("/v1/harnesses/auth/refresh", {})
    await ask("/v1/projects", { id: "project", folderPath: join(home, "project") })
    await ask("/v1/sessions", { id: CHAT, projectId: "project", harnessId: "codex" })
    expect((await codex())?.configOptions).not.toEqual([])
    await vi.waitFor(() => expect(waiting()).toBeLessThanOrEqual(1), patience)

    replaceCodex(NEVER_ANSWERS)
    const kept = waiting()
    const most = highest(waiting)
    const looks = await Promise.all(Array.from({ length: 6 }, codex))
    await ask("/v1/harnesses/auth/refresh", {})
    await sleep(SILENCE_MS)

    expect(looks.every((look) => look?.inspectionFailed === true)).toBe(true)
    expect(most()).toBeLessThanOrEqual(kept + 2)
    await vi.waitFor(() => expect(waiting()).toBeLessThanOrEqual(kept), patience)

    bringCodexBack()
    await vi.waitFor(
      async () => expect((await codex())?.configOptions ?? []).not.toEqual([]),
      patience
    )
  },
  120_000
)
