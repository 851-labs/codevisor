import type { HarnessDefinition } from "@codevisor/agent-runtime"
import { makeHarnessLifecycleManager, type LifecycleProcess } from "@codevisor/harness-manager"
import { Effect } from "effect"
import { describe, expect, it, vi } from "vitest"

import { jsonRequest, makeServices, run, startWithApp } from "../test-support.js"
import { field, itemsOf } from "./response-test-support.js"

const KIRO: HarnessDefinition = {
  id: "kiro",
  name: "Kiro CLI",
  symbolName: "terminal",
  provider: "acp",
  detectBinaries: ["kiro-cli"],
  installMethods: [{ kind: "curl", command: "curl -fsSL https://example.test/install | bash" }],
  launch: { kind: "executable", command: "kiro-cli", args: ["acp"] }
}
const post = { method: "POST", body: "{}" }

const openMachine = async () => {
  const { services } = await makeServices("failing-installer")
  const agents = {
    ...services.agents,
    catalog: [KIRO],
    refreshEnvironment: Effect.void,
    discoverHarnesses: Effect.succeed([
      {
        id: KIRO.id,
        name: KIRO.name,
        symbolName: KIRO.symbolName,
        source: "registry" as const,
        launchKind: "executable" as const,
        enabled: true,
        readiness: { state: "unavailable" as const, detail: "CLI not found on PATH" }
      }
    ])
  }
  const started: Array<string> = []
  const spawnShell = (command: string): LifecycleProcess => {
    started.push(command)
    const ended: Array<(exitCode: number) => void> = []
    setTimeout(() => ended.forEach((end) => end(1)))
    return { kill: () => {}, onExit: (end) => ended.push(end), onOutput: () => {} }
  }
  const startServer = () =>
    startWithApp({
      ...services,
      agents,
      lifecycle: makeHarnessLifecycleManager({
        agents,
        db: services.db,
        resolveEnv: async () => process.env,
        spawnShell,
        terminal: services.terminal
      })
    })
  return { services, startServer, started }
}
type Server = Awaited<ReturnType<Awaited<ReturnType<typeof openMachine>>["startServer"]>>

const failure = async (server: Server) => {
  const { body } = await jsonRequest(server, "/v1/harnesses?include=lifecycle")
  return field(itemsOf(body)[0], "lifecycle")
}
const syncOften = async (server: Server) => {
  for (let i = 0; i < 20; i++) {
    const { status } = await jsonRequest(server, "/v1/sync/harnesses/reconcile", post)
    expect(status).toBe(200)
    await vi.waitFor(async () => expect(await failure(server)).toMatchObject({ phase: "failed" }))
  }
}

describe("an installer that always fails", () => {
  it("is started once by the sync, not again with each one or after a restart", async () => {
    const machine = await openMachine()
    await run(
      machine.services.db.mergeSyncEntries("harnesses", [
        {
          key: KIRO.id,
          value: { enabled: true, installed: true },
          timestamp: { wallMs: 1, counter: 0, deviceId: "elsewhere" }
        }
      ])
    )
    await syncOften(await machine.startServer())
    expect(machine.started).toHaveLength(1)

    const restarted = await machine.startServer()
    await syncOften(restarted)
    expect(machine.started).toHaveLength(1)
    expect(await failure(restarted)).toMatchObject({ failedPhase: "installing" })

    const asked = await jsonRequest(restarted, `/v1/harnesses/${KIRO.id}/install`, post)
    expect(asked.status).toBe(202)
    await syncOften(restarted)
    expect(machine.started).toHaveLength(2)
  })
})
