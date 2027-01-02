import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import type { RunningCodevisorServer } from "@codevisor/server/src/server-context-types.js"
import { bodyId, jsonRequest } from "@codevisor/server/src/test-support.js"
import { Effect } from "effect"
import { describe, expect, it, vi } from "vitest"

import { shaped } from "./reading.js"
import { openReports } from "./stand-in-reports.js"
import { startWithStandIns } from "./stand-in-server.js"

const PATIENCE = { timeout: 15_000, interval: 50 }

const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) })

const installerShell = (home: string) => `#!/bin/sh
for last; do :; done
case "$last" in
  *codex*)
    echo started >> "${home}/installs"
    while [ ! -e "${home}/outcome" ]; do sleep 0.05; done
    read outcome < "${home}/outcome"
    rm "${home}/outcome"
    [ "$outcome" = fails ] && { echo "no network"; exit 6; }
    [ "$outcome" = works ] || exit 0
    mkdir -p "${home}/.local/bin"
    printf '#!/bin/sh\\n' > "${home}/.local/bin/codex"
    chmod 755 "${home}/.local/bin/codex"
    touch "${home}/codex"
    ;;
  *) exec /usr/bin/env ;;
esac
`

const openMachine = async () => {
  const windows = process.platform === "win32"
  const stand = await startWithStandIns(windows ? ["curl"] : [], {}, {})
  const { server, home, agents } = stand
  if (!windows) {
    const shell = join(home, "shell")
    writeFileSync(shell, installerShell(home))
    chmodSync(shell, 0o755)
  }
  Object.assign(agents, {
    discoverHarnesses: Effect.sync(() => [
      {
        id: "codex",
        name: "Codex",
        symbolName: "terminal",
        source: "registry",
        launchKind: "native",
        enabled: true,
        readiness: existsSync(join(home, "codex"))
          ? { state: "ready", path: join(home, "codex"), version: "1.0.0" }
          : { state: "unavailable", detail: "CLI not found on PATH" }
      }
    ])
  })
  const folderPath = join(home, "project")
  mkdirSync(folderPath)
  const projectId = bodyId(await jsonRequest(server, "/v1/projects", post({ folderPath })))
  const chat = bodyId(
    await jsonRequest(server, "/v1/sessions", post({ projectId, harnessId: "codex" }))
  )
  const send = (text: string) => jsonRequest(server, `/v1/sessions/${chat}/prompt`, post({ text }))
  const transcript = async () =>
    shaped<{
      items: Array<{ role: string; text?: string; stopKind?: string; stopDetail?: string }>
      updateGate?: { harnessName: string; reason?: string }
    }>((await jsonRequest(server, `/v1/sessions/${chat}/transcript`)).body)
  return {
    ...stand,
    chat,
    send,
    transcript,
    endInstall: (outcome: "works" | "fails" | "leaves nothing") =>
      writeFileSync(join(home, "outcome"), `${outcome}\n`),
    installs: () => readFileSync(join(home, "installs"), "utf8").trim().split("\n").length,
    wantsCodex: async () => {
      const value = {
        name: "Codex",
        symbolName: "terminal",
        enabled: true,
        installed: true,
        uninstall: false
      }
      const timestamp = { wallMs: Date.now(), counter: 0, deviceId: "another-machine" }
      const saved = await jsonRequest(server, "/v1/sync/harnesses", {
        method: "PUT",
        body: JSON.stringify({ entries: [{ key: "codex", value, timestamp }] })
      })
      expect(saved.status).toBe(200)
    }
  }
}

describe("a message to an agent that isn't installed", () => {
  it("waits for the install the machine is meant to have, and then starts by itself", async () => {
    const machine = await openMachine()
    await machine.wantsCodex()

    await machine.send("hello")
    await vi.waitFor(
      async () =>
        expect(await machine.transcript()).toMatchObject({
          updateGate: { harnessName: "Codex", reason: "installing" }
        }),
      PATIENCE
    )
    expect(machine.agents.prompts).toEqual([])

    machine.endInstall("works")
    await vi.waitFor(
      () => expect(machine.agents.prompts).toEqual([[expect.any(String), "hello"]]),
      PATIENCE
    )
    expect(await machine.transcript()).not.toHaveProperty("updateGate")
  })

  it("says why the install failed, and tries it again with the next message", async () => {
    const reports = await openReports()
    const machine = await openMachine()
    await machine.wantsCodex()
    await machine.send("first")
    machine.endInstall("fails")

    await vi.waitFor(
      async () =>
        expect((await machine.transcript()).items.at(-1)).toMatchObject({
          stopKind: "notInstalled",
          stopDetail: expect.stringMatching(
            /^Codex couldn't be installed on this machine\.[^]*no network/
          )
        }),
      PATIENCE
    )
    expect(await lifecycle(machine.server)).toMatchObject({ phase: "failed" })
    await machine.send("second")
    machine.endInstall("works")
    await vi.waitFor(
      () => expect(machine.agents.prompts).toEqual([[expect.any(String), "second"]]),
      PATIENCE
    )
    expect(machine.installs()).toBe(2)
    expect(reports).toEqual([])
  })

  it.skipIf(process.platform === "win32" || existsSync("/Applications/ChatGPT.app"))(
    "says so when the installer ends well and the agent still isn't there",
    async () => {
      const machine = await openMachine()
      await machine.wantsCodex()
      await machine.send("hello")
      machine.endInstall("leaves nothing")

      await vi.waitFor(
        async () =>
          expect((await machine.transcript()).items.at(-1)).toMatchObject({
            stopKind: "notInstalled",
            stopDetail: expect.stringContaining("could not find Codex")
          }),
        PATIENCE
      )
      expect(await lifecycle(machine.server)).toMatchObject({
        phase: "failed",
        failedPhase: "installing"
      })
    }
  )

  it("says so plainly when nothing is going to install it", async () => {
    const reports = await openReports()
    const machine = await openMachine()

    await machine.send("hello")

    await vi.waitFor(
      async () =>
        expect((await machine.transcript()).items.at(-1)).toMatchObject({
          role: "assistant",
          stopKind: "notInstalled",
          stopDetail: expect.stringContaining("Codex isn't installed on this machine.")
        }),
      PATIENCE
    )
    expect(existsSync(join(machine.home, "installs"))).toBe(false)
    expect(machine.agents.prompts).toEqual([])
    expect(reports).toEqual([])
  })
})

const lifecycle = async (server: RunningCodevisorServer) => {
  const { body } = await jsonRequest(server, "/v1/harnesses?include=lifecycle")
  return shaped<Array<{ lifecycle?: object }>>(body)[0]?.lifecycle
}
const syncOften = async (server: RunningCodevisorServer) => {
  for (let i = 0; i < 20; i++) {
    expect((await jsonRequest(server, "/v1/sync/harnesses/reconcile", post({}))).status).toBe(200)
    await vi.waitFor(
      async () => expect(await lifecycle(server)).toMatchObject({ phase: "failed" }),
      PATIENCE
    )
  }
}

describe("an agent whose installer fails", () => {
  it("is installed once by the sync, not again with each one or after a restart", async () => {
    const machine = await openMachine()
    await machine.wantsCodex()
    machine.endInstall("fails")
    await syncOften(machine.server)
    expect(machine.installs()).toBe(1)

    const restarted = await machine.startAgain()
    await syncOften(restarted)
    expect(machine.installs()).toBe(1)
    expect(await lifecycle(restarted)).toMatchObject({
      failedPhase: "installing",
      error: expect.stringContaining("no network")
    })

    machine.endInstall("works")
    const asked = await jsonRequest(restarted, "/v1/harnesses/codex/install", post({}))
    expect(asked.status).toBe(202)
    await vi.waitFor(async () => expect(await lifecycle(restarted)).toBeUndefined(), PATIENCE)
    expect(machine.installs()).toBe(2)
  })
})
