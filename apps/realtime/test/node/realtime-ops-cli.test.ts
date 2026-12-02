import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { join } from "node:path"

import { DEV_REALTIME_SIGNING_KEY } from "@codevisor/cloud-realtime"
import { afterEach, describe, expect, it } from "vitest"

import { REHEARSAL } from "../../ops/model.js"
import { FORWARD_SECRET, simulatedCloud, type SimulatedCloud } from "./simulated-cloud.js"
import { startSimulatedServers, type SimulatedServers } from "./simulated-servers.js"

const realtimeDirectory = join(import.meta.dirname, "../..")

let servers: SimulatedServers | undefined

afterEach(async () => {
  await servers?.stop()
  servers = undefined
})

const ops = (args: ReadonlyArray<string>, environment: Record<string, string>) =>
  new Promise<{ code: number | null; output: string }>((resolve) => {
    const child = spawn("bun", ["run", "--silent", "realtime-ops", ...args], {
      cwd: realtimeDirectory,
      env: {
        ...process.env,
        ...environment,
        REALTIME_SIGNING_KEY: DEV_REALTIME_SIGNING_KEY,
        FORWARD_SECRET
      },
      stdio: ["ignore", "pipe", "pipe"]
    })
    let output = ""
    child.stdout.on("data", (chunk) => (output += String(chunk)))
    child.stderr.on("data", (chunk) => (output += String(chunk)))
    child.once("close", (code) => resolve({ code, output }))
  })

const started = async (cloud: SimulatedCloud) => {
  cloud.state.propagationProbes = 1
  servers = await startSimulatedServers(cloud)
  return servers.environment
}

describe("the realtime ops script as the workflows run it", () => {
  it("goes live on cloud.codevisor.dev, deploys again from main, and rolls back to combined", async () => {
    const cloud = simulatedCloud()
    const environment = await started(cloud)

    const live = await ops(["go-live"], environment)
    expect(live.output).toContain("ok: Fly trusts the Worker's forwarded client address")
    expect(live.output).toContain("DNS unchanged: managed AAAA 100:: proxied")
    expect(live.output).toMatch(/hop: \/\.well-known\/codevisor through cloud\.codevisor\.dev p50/)
    expect(live.output).toContain("live: realtime version")
    expect(live.code).toBe(0)
    const deployed = cloud.state.versions.get(cloud.state.deployed)!
    expect(deployed.config).toMatchObject({
      name: "codevisor-cloud",
      routes: expect.arrayContaining([{ pattern: "cloud.codevisor.dev", custom_domain: true }]),
      vars: { FORWARD_UNMATCHED_TO: "https://codevisor-cloud.fly.dev" }
    })
    expect(deployed.secrets).toEqual({ FORWARD_SECRET })
    expect(servers!.deployedFiles.filter((file) => existsSync(file))).toEqual([])

    const again = await ops(["deploy"], environment)
    expect(again.code).toBe(0)

    const back = await ops(["rollback", "--to", "combined-1"], environment)
    expect(back.output).toContain("rolled back: cloud.codevisor.dev runs version combined-1")
    expect(back.code).toBe(0)
  }, 120_000)

  it("rehearses on its own Worker: setup, a forced failure that rolls back, go-live, rollback, teardown", async () => {
    const cloud = simulatedCloud(REHEARSAL)
    cloud.state.domainService = undefined
    const environment = await started(cloud)
    const rehearsal = ["--target", "rehearsal"]

    const setup = await ops([...rehearsal, "rehearsal-setup"], environment)
    expect(setup.code).toBe(0)
    const standIn = cloud.state.deployed

    const forced = await ops([...rehearsal, "go-live"], {
      ...environment,
      OPS_INJECT_FAILURE: "after-deploy"
    })
    expect(forced.output).toContain(`and was rolled back to ${standIn}`)
    expect(forced.code).not.toBe(0)
    expect(cloud.state.deployed).toBe(standIn)

    expect((await ops([...rehearsal, "go-live"], environment)).code).toBe(0)
    expect((await ops([...rehearsal, "rollback", "--to", standIn], environment)).code).toBe(0)

    const teardown = await ops([...rehearsal, "rehearsal-teardown"], environment)
    expect(teardown.code).toBe(0)
    expect(cloud.events.at(-1)).toBe("delete Worker")
  }, 120_000)

  it("refuses to inject failures into production or to set up or tear it down as a rehearsal", async () => {
    const cloud = simulatedCloud()
    const environment = await started(cloud)

    const injected = await ops(["go-live"], { ...environment, OPS_INJECT_FAILURE: "after-deploy" })
    expect(injected.output).toContain("Failures can't be injected into production")
    for (const command of ["rehearsal-setup", "rehearsal-teardown"]) {
      const refused = await ops([command], environment)
      expect(refused.output).toContain("Only the rehearsal target can be set up or torn down")
    }
    expect(cloud.events).toEqual([])
  }, 60_000)
})
