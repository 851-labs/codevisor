import { describe, expect, it } from "vitest"

import { deployRealtime, rollback, served, type DeployPlan } from "../../ops/realtime.js"
import { FORWARD_SECRET, simulatedCloud } from "./simulated-cloud.js"

const plan = (servedBy: "combined" | "realtime", secret = FORWARD_SECRET): DeployPlan => ({
  expect: servedBy,
  strict: true,
  config: { name: "codevisor-cloud" },
  secrets: { FORWARD_SECRET: secret }
})

describe("putting realtime on cloud.codevisor.dev with a Worker deploy", () => {
  it("goes live, forwards the rest to Fly with the client trusted, and leaves DNS alone", async () => {
    const cloud = simulatedCloud()

    const version = await deployRealtime(cloud.infra, plan("combined"))

    expect(await served(cloud.infra)).toBe("realtime")
    expect(cloud.state.deployed).toBe(version)
    expect(cloud.state.domainService).toBe("codevisor-cloud")
    expect(cloud.state.records).toEqual([
      { id: "managed", type: "AAAA", content: "100::", proxied: true }
    ])
  })

  it("keeps deploying from main once realtime serves the host, and rolls back to combined", async () => {
    const cloud = simulatedCloud()
    await deployRealtime(cloud.infra, plan("combined"))

    const next = await deployRealtime(cloud.infra, { ...plan("realtime"), strict: false })
    expect(cloud.state.served).toBe(next)

    await rollback(cloud.infra, "combined-1")
    expect(await served(cloud.infra)).toBe("combined")
  })

  it("changes nothing when Fly doesn't hold the same forward secret", async () => {
    const cloud = simulatedCloud()
    cloud.state.flyForwardSecret = "different"

    await expect(deployRealtime(cloud.infra, plan("combined"))).rejects.toThrow(
      /Fly trusts the Worker's forwarded client address/
    )
    expect(cloud.events).toEqual([])
  })

  it("changes nothing when the host isn't served the way the step expects", async () => {
    const cloud = simulatedCloud()

    await expect(deployRealtime(cloud.infra, plan("realtime"))).rejects.toThrow(/it's combined/)
    expect(cloud.events).toEqual([])
  })

  it("rolls itself back when Fly stops answering after the deploy", async () => {
    const cloud = simulatedCloud()
    cloud.state.flyFailsOnDeploy = true

    await expect(deployRealtime(cloud.infra, plan("combined"))).rejects.toThrow(
      /rolled back to combined-1/
    )
    expect(cloud.events.at(-1)).toBe("activate combined-1")
    expect(await served(cloud.infra)).toBe("combined")
  })

  it("rolls itself back when the failure is injected right after the deploy", async () => {
    const cloud = simulatedCloud()
    const infra = { ...cloud.infra, fault: "after-deploy" as const }

    await expect(deployRealtime(infra, plan("combined"))).rejects.toThrow(/injected failure/)
    expect(await served(cloud.infra)).toBe("combined")
  })

  it("stops if the host's DNS changed under the deploy", async () => {
    const cloud = simulatedCloud()
    const infra = {
      ...cloud.infra,
      workers: {
        ...cloud.infra.workers,
        deploy: async (input: Parameters<typeof cloud.infra.workers.deploy>[0]) => {
          cloud.state.records = []
          return cloud.infra.workers.deploy(input)
        }
      }
    }

    await expect(deployRealtime(infra, plan("combined"))).rejects.toThrow(/DNS changed/)
  })
})
