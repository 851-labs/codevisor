import type { CodevisorDatabaseService } from "@codevisor/db"
import type { FetchLike } from "@codevisor/updater"
import { Effect } from "effect"
import { afterEach, describe, expect, it, vi } from "vitest"

import { FAILED_INSTALLS_SETTING } from "./harness-failed-installs.js"
import {
  cleanupLifecycleTests,
  fakeAgentRuntime,
  fakeSpawner,
  fakeTerminal,
  harness,
  installableDefinition,
  jsonResponse,
  makeBinDir,
  makeDb,
  run,
  waitForLifecycleSettle
} from "./harness-lifecycle-test-support.js"
import { makeHarnessLifecycleManager } from "./harness-lifecycle.js"

afterEach(cleanupLifecycleTests)
afterEach(() => vi.useRealTimers())

const MINUTE = 60_000
const ID = "fake-cli"
const missing = { ...harness(ID, ""), readiness: { state: "unavailable" as const } }

const openMachine = async (db: CodevisorDatabaseService) => {
  const state = { now: 1_000_000, version: "1.0.0" }
  const fetchImpl: FetchLike = async () => jsonResponse({ "dist-tags": { latest: state.version } })
  const { processes, spawnShell } = fakeSpawner()
  const bin = makeBinDir(["npm", "fake-cli"])
  const start = () =>
    makeHarnessLifecycleManager({
      agents: fakeAgentRuntime({
        catalog: [installableDefinition],
        discoverHarnesses: Effect.succeed([missing]),
        refreshEnvironment: Effect.void
      }),
      db,
      fetchImpl,
      now: () => state.now,
      platform: "linux",
      resolveEnv: async () => ({ PATH: bin }),
      spawnShell,
      terminal: fakeTerminal().terminal
    })
  return { processes, start, state }
}
type Machine = Awaited<ReturnType<typeof openMachine>>
type Lifecycle = ReturnType<Machine["start"]>

const install = async (machine: Machine, lifecycle: Lifecycle, output: string, code: number) => {
  await lifecycle.beginInstall(ID)
  const settled = waitForLifecycleSettle(lifecycle)
  machine.processes.at(-1)?.emitOutput(output)
  machine.processes.at(-1)?.emitExit(code)
  await settled
}
const savedFailure = async (db: CodevisorDatabaseService) =>
  JSON.parse((await run(db.getMachineSetting(FAILED_INSTALLS_SETTING))) ?? "{}")[ID]
const lifecycleShown = async (lifecycle: Lifecycle) =>
  (await lifecycle.decorateHarnesses([missing]))[0]?.lifecycle

describe("an agent that could not be installed", () => {
  it("waits and says why, also after a restart, until somebody installs it", async () => {
    const db = await makeDb()
    const machine = await openMachine(db)
    const first = machine.start()
    expect(await first.waitsToInstall(ID)).toBe(false)
    await install(machine, first, "administrator rights needed", 1)
    expect(await first.waitsToInstall(ID)).toBe(true)
    await vi.waitFor(async () =>
      expect(await savedFailure(db)).toMatchObject({ newestVersion: "1.0.0" })
    )

    const second = machine.start()
    machine.state.now += 30 * 24 * 60 * MINUTE
    expect(await second.waitsToInstall(ID)).toBe(true)
    expect(await lifecycleShown(second)).toMatchObject({
      phase: "failed",
      failedPhase: "installing",
      error: expect.stringContaining("administrator rights needed")
    })

    await install(machine, second, "", 0)
    expect(await second.waitsToInstall(ID)).toBe(false)
    await vi.waitFor(async () => expect(await savedFailure(db)).toBeUndefined())
    expect(await lifecycleShown(machine.start())).toBeUndefined()
  })

  it("may be tried again once the wish for it was taken back", async () => {
    const db = await makeDb()
    const machine = await openMachine(db)
    await install(machine, machine.start(), "no room", 1)
    await vi.waitFor(async () => expect(await savedFailure(db)).toBeDefined())
    const lifecycle = machine.start()
    await lifecycleShown(lifecycle)
    lifecycle.clearFailure(ID)
    expect(await lifecycle.waitsToInstall(ID)).toBe(false)
    expect(await lifecycleShown(lifecycle)).toBeUndefined()
  })

  it("is due once for each newer version", async () => {
    const db = await makeDb()
    const machine = await openMachine(db)
    const lifecycle = machine.start()
    const due: Array<string> = []
    lifecycle.onInstallDue((id) => due.push(id))
    await install(machine, lifecycle, "no room", 1)
    await vi.waitFor(async () => expect(await savedFailure(db)).toHaveProperty("newestVersion"))
    await lifecycle.checkForUpdates(true)
    expect(due).toEqual([])

    machine.state.version = "1.1.0"
    await lifecycle.checkForUpdates(true)
    expect(due).toEqual([ID])
    expect(await lifecycle.waitsToInstall(ID)).toBe(false)

    await install(machine, lifecycle, "no room", 1)
    await vi.waitFor(async () =>
      expect(await savedFailure(db)).toMatchObject({ newestVersion: "1.1.0" })
    )
    await lifecycle.checkForUpdates(true)
    expect(due).toEqual([ID])
    expect(await lifecycle.waitsToInstall(ID)).toBe(true)
  })

  it("is tried again after growing waits when only the connection was missing", async () => {
    const machine = await openMachine(await makeDb())
    const lifecycle = machine.start()
    for (const minutes of [5, 15, 60, 180, 360, 360]) {
      await install(machine, lifecycle, "curl: (6) Could not resolve host: example.test", 6)
      machine.state.now += minutes * MINUTE - 1
      expect(await lifecycle.waitsToInstall(ID)).toBe(true)
      machine.state.now += 1
      expect(await lifecycle.waitsToInstall(ID)).toBe(false)
    }
  })

  it("says when the wait for a connection is over, also after a restart", async () => {
    const db = await makeDb()
    const machine = await openMachine(db)
    await install(machine, machine.start(), "npm error code ENOTFOUND", 1)
    await vi.waitFor(async () => expect(await savedFailure(db)).toHaveProperty("offline"))

    const due: Array<string> = []
    vi.useFakeTimers()
    const lifecycle = machine.start()
    lifecycle.onInstallDue((id) => due.push(id))
    await lifecycle.waitsToInstall(ID)
    await vi.advanceTimersByTimeAsync(5 * MINUTE - 1)
    expect(due).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(due).toEqual([ID])
  })

  it("starts over when what was saved can't be read", async () => {
    const db = await makeDb()
    for (const saved of ["{", "3", `{"${ID}":{"error":1}}`, `{"${ID}":null}`]) {
      await run(db.setMachineSetting(FAILED_INSTALLS_SETTING, saved))
      expect(await (await openMachine(db)).start().waitsToInstall(ID)).toBe(false)
    }
  })
})
