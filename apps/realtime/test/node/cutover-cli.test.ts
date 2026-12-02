import { spawn } from "node:child_process"
import { join } from "node:path"

import { DEV_REALTIME_SIGNING_KEY } from "@codevisor/cloud-realtime"
import { afterEach, describe, expect, it } from "vitest"

import { topology } from "../../ops/cutover.js"
import { REHEARSAL, simulation, type Simulation } from "./simulated-infra.js"
import { startSimulatedServers, type SimulatedServers } from "./simulated-servers.js"

const realtimeDirectory = join(import.meta.dirname, "../..")

let servers: SimulatedServers | undefined

afterEach(async () => {
  await servers?.stop()
  servers = undefined
})

interface Run {
  readonly code: number | null
  readonly output: string
}

const start = (command: string, environment: Record<string, string>) => {
  const child = spawn("bun", ["run", "--silent", "cutover", command], {
    cwd: realtimeDirectory,
    env: { ...process.env, ...environment, REALTIME_SIGNING_KEY: DEV_REALTIME_SIGNING_KEY },
    stdio: ["ignore", "pipe", "pipe"]
  })
  let output = ""
  child.stdout.on("data", (chunk) => (output += String(chunk)))
  child.stderr.on("data", (chunk) => (output += String(chunk)))
  const done = new Promise<Run>((resolve) =>
    child.once("close", (code) => resolve({ code, output }))
  )
  return { child, done }
}

const cutover = (command: string, environment: Record<string, string>): Promise<Run> =>
  start(command, environment).done

const preparedServers = async (sim: Simulation) => {
  sim.state.propagationProbes = 1
  servers = await startSimulatedServers(sim)
  const prepared = await cutover("prepare", servers.environment)
  expect(prepared.code).toBe(0)
  return servers.environment
}

const until = async (condition: () => boolean) => {
  while (!condition()) await new Promise((resolve) => setTimeout(resolve, 20))
}

describe("the cutover script as the workflow runs it", () => {
  it("prepares, switches and rolls back end to end against simulated Cloudflare and Fly", async () => {
    const sim = simulation()
    const environment = await preparedServers(sim)

    const switched = await cutover("switch", environment)
    expect(switched.output).toContain("switched; to roll back")
    expect(switched.code).toBe(0)
    expect(await topology(sim.infra)).toBe("split")

    const rolledBack = await cutover("rollback", environment)
    expect(rolledBack.output).toContain("rolled back to the combined Worker")
    expect(rolledBack.code).toBe(0)
    expect(await topology(sim.infra)).toBe("combined")
    expect(sim.state.deployed).toBe("combined-1")
    expect(sim.state.dnsGaps).toEqual([1])
  }, 120_000)

  it("recovers on its own from a failure injected right after the detach, then rolls back", async () => {
    const sim = simulation(REHEARSAL)
    const environment = await preparedServers(sim)

    const failed = await cutover("switch", {
      ...environment,
      CUTOVER_INJECT_FAILURE: "after-detach"
    })
    expect(failed.output).toContain("injected failure after-detach")
    expect(failed.output).toContain("custom domain is back")
    expect(failed.code).not.toBe(0)
    expect(sim.state.customDomain).toBe(true)
    expect(sim.state.dnsGaps).toEqual([1])

    const rolledBack = await cutover("rollback", environment)
    expect(rolledBack.code).toBe(0)
    expect(await topology(sim.infra)).toBe("combined")
  }, 120_000)

  it("refuses to inject a failure into production", async () => {
    const sim = simulation()
    servers = await startSimulatedServers(sim)

    const refused = await cutover("switch", {
      ...servers.environment,
      CUTOVER_INJECT_FAILURE: "after-detach"
    })
    expect(refused.output).toContain("Failures can't be injected into production")
    expect(refused.code).not.toBe(0)
    expect(sim.events).toEqual([])
  }, 60_000)

  it("reattaches the custom domain when the workflow is cancelled in the middle of the DNS move", async () => {
    const sim = simulation(REHEARSAL)
    const environment = await preparedServers(sim)

    const switching = start("switch", environment)
    await until(() => sim.state.routes.length > 0)
    sim.state.flyHealthy = false
    await until(() => sim.state.records.length > 0)
    switching.child.kill("SIGTERM")
    const cancelled = await switching.done

    expect(cancelled.output).toContain("SIGTERM in the middle of the DNS move")
    expect(cancelled.code).toBe(130)
    expect(sim.state.customDomain).toBe(true)
    expect(sim.state.records).toEqual([])
  }, 120_000)
})
