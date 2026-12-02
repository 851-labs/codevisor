import { describe, expect, it } from "vitest"

import {
  deployRealtime,
  detachHostname,
  rollback,
  served,
  type DeployPlan
} from "../../ops/realtime.js"
import { FORWARD_SECRET, simulatedCloud } from "./simulated-cloud.js"

const plan = (servedBy: "combined" | "realtime", secret = FORWARD_SECRET): DeployPlan => ({
  expect: servedBy,
  strict: true,
  config: {
    name: "codevisor-cloud",
    routes: [{ pattern: "cloud.codevisor.dev", custom_domain: true }]
  },
  hosts: ["cloud.codevisor.dev"],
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

  it("attaches a brand-new hostname with the deploy and waits until Cloudflare publishes it", async () => {
    const cloud = simulatedCloud()
    const both = {
      ...plan("combined"),
      config: {
        name: "codevisor-cloud",
        routes: [
          { pattern: "cloud.codevisor.dev", custom_domain: true },
          { pattern: "realtime.codevisor.dev", custom_domain: true }
        ]
      },
      hosts: ["cloud.codevisor.dev", "realtime.codevisor.dev"]
    }

    await deployRealtime(cloud.infra, both)

    expect(cloud.state.otherDomains.get("realtime.codevisor.dev")).toBe("codevisor-cloud")
    expect(cloud.state.unpublished.get("realtime.codevisor.dev")).toBeLessThan(0)
  })

  it("refuses to deploy a hostname that already has DNS records or belongs to another Worker", async () => {
    const hosts = ["cloud.codevisor.dev", "realtime.codevisor.dev"]
    const taken = simulatedCloud()
    taken.state.otherRecords.set("realtime.codevisor.dev", [
      { id: "theirs", type: "CNAME", content: "elsewhere.example", proxied: false }
    ])
    await expect(deployRealtime(taken.infra, { ...plan("combined"), hosts })).rejects.toThrow(
      /realtime\.codevisor\.dev.*has DNS records/
    )
    expect(taken.events).toEqual([])

    const other = simulatedCloud()
    other.state.otherDomains.set("realtime.codevisor.dev", "some-other-worker")
    await expect(deployRealtime(other.infra, { ...plan("combined"), hosts })).rejects.toThrow(
      /custom domain of some-other-worker/
    )
    expect(other.events).toEqual([])
  })

  it("refuses a deploy whose config would detach a hostname the Worker has", async () => {
    const cloud = simulatedCloud()
    cloud.state.otherDomains.set("realtime.codevisor.dev", "codevisor-cloud")

    await expect(deployRealtime(cloud.infra, plan("combined"))).rejects.toThrow(
      /doesn't list realtime\.codevisor\.dev, so the deploy would detach it/
    )
    expect(cloud.events).toEqual([])
  })

  it("detaches a secondary hostname only on purpose, never the main one or an advertised one", async () => {
    const cloud = simulatedCloud()
    cloud.state.otherDomains.set("realtime.codevisor.dev", "codevisor-cloud")

    await expect(
      detachHostname(cloud.infra, "cloud.codevisor.dev", async () => false)
    ).rejects.toThrow(/main hostname/)
    await expect(
      detachHostname(cloud.infra, "realtime.codevisor.dev", async () => true)
    ).rejects.toThrow(/advertises/)
    await detachHostname(cloud.infra, "realtime.codevisor.dev", async () => false)
    expect(cloud.events).toEqual(["detach realtime.codevisor.dev"])
    expect(cloud.state.otherDomains.has("realtime.codevisor.dev")).toBe(false)
  })
})
