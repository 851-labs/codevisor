import { spawn } from "node:child_process"
import { join } from "node:path"

import { DEV_REALTIME_SIGNING_KEY } from "@codevisor/cloud-realtime"
import { afterEach, describe, expect, it } from "vitest"

import { topology } from "../../ops/cutover.js"
import { simulation } from "./simulated-infra.js"
import { startSimulatedServers, type SimulatedServers } from "./simulated-servers.js"

const realtimeDirectory = join(import.meta.dirname, "../..")

let servers: SimulatedServers | undefined

afterEach(async () => {
  await servers?.stop()
  servers = undefined
})

const cutover = (command: string, environment: Record<string, string>) =>
  new Promise<{ code: number | null; output: string }>((resolve) => {
    const child = spawn("bun", ["run", "--silent", "cutover", command], {
      cwd: realtimeDirectory,
      env: { ...process.env, ...environment, REALTIME_SIGNING_KEY: DEV_REALTIME_SIGNING_KEY },
      stdio: ["ignore", "pipe", "pipe"]
    })
    let output = ""
    child.stdout.on("data", (chunk) => (output += String(chunk)))
    child.stderr.on("data", (chunk) => (output += String(chunk)))
    child.once("close", (code) => resolve({ code, output }))
  })

describe("the cutover script as the workflow runs it", () => {
  it("prepares, switches and rolls back end to end against simulated Cloudflare and Fly", async () => {
    const sim = simulation()
    sim.state.propagationProbes = 1
    servers = await startSimulatedServers(sim)

    const prepared = await cutover("prepare", servers.environment)
    expect(prepared.output).toContain("uploaded realtime version")
    expect(prepared.code).toBe(0)

    const switched = await cutover("switch", servers.environment)
    expect(switched.output).toContain("switched; to roll back")
    expect(switched.code).toBe(0)
    expect(await topology(sim.infra)).toBe("split")

    const rolledBack = await cutover("rollback", servers.environment)
    expect(rolledBack.output).toContain("rolled back to the combined Worker")
    expect(rolledBack.code).toBe(0)
    expect(await topology(sim.infra)).toBe("combined")
    expect(sim.state.deployed).toBe("combined-1")
  }, 120_000)
})
