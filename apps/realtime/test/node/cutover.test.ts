import { describe, expect, it } from "vitest"

import { prepare, rollback, servedTopology, switchOver, topology } from "../../ops/cutover.js"
import { ROUTE_PATTERNS, simulation } from "./simulated-infra.js"

const vars = { REALTIME_PUBLIC_KEYS: "[]", RELAY_MAP: "[]" }

const prepared = async () => {
  const sim = simulation()
  await prepare(sim.infra, vars)
  sim.events.length = 0
  return sim
}

describe("cutover", () => {
  it("prepares without touching traffic: edge secret on both sides, certificate, and an undeployed version", async () => {
    const sim = simulation()

    const version = await prepare(sim.infra, vars)

    expect(sim.state.deployed).toBe("combined-1")
    expect(sim.state.customDomain).toBe(true)
    expect(sim.state.flyEdgeSecret).toBeDefined()
    expect(sim.state.edgeRuleSecret).toBe(sim.state.flyEdgeSecret)
    expect(sim.state.acmeRecords.get("_acme-challenge.cloud.codevisor.dev")).toBe(
      "cloud.codevisor.dev.abc.flydns.net"
    )
    expect(sim.events).toContain(`upload ${version} forwarding to https://codevisor-cloud.fly.dev`)
  })

  it("switches only once the realtime version is live, then points the host at Fly", async () => {
    const sim = await prepared()

    await switchOver(sim.infra, ROUTE_PATTERNS)

    expect(await topology(sim.infra)).toBe("split")
    expect(sim.events[0]).toMatch(/^deploy realtime-/)
    expect(sim.events.slice(1, 4)).toEqual(
      ROUTE_PATTERNS.map((pattern) => `create route ${pattern}`)
    )
    expect(sim.events.slice(4)).toEqual(["detach custom domain", "create CNAME to Fly"])
    expect(sim.state.served).toBe(sim.state.deployed)
  })

  it("rolls back to the combined Worker it was prepared from, live before and after DNS", async () => {
    const sim = await prepared()
    await switchOver(sim.infra, ROUTE_PATTERNS)
    sim.events.length = 0

    await rollback(sim.infra, ROUTE_PATTERNS)

    expect(await topology(sim.infra)).toBe("combined")
    expect(sim.events[0]).toBe("deploy combined-1")
    expect(sim.events.slice(1, 3)).toEqual(["delete CNAME", "attach custom domain"])
    expect(sim.state.routes).toEqual([])
    expect(sim.state.served).toBe("combined-1")
  })

  it("puts the custom domain back if the host can't be pointed at Fly", async () => {
    const sim = await prepared()
    sim.state.failNextOriginRecord = true

    await expect(switchOver(sim.infra, ROUTE_PATTERNS)).rejects.toThrow(/custom domain is back/)
    expect(sim.state.customDomain).toBe(true)
  })

  it("changes nothing when a check fails before the switch", async () => {
    for (const breakIt of [
      (sim: ReturnType<typeof simulation>) => void (sim.state.sslMode = "flexible"),
      (sim: ReturnType<typeof simulation>) => void (sim.state.hostCertificate = false),
      (sim: ReturnType<typeof simulation>) => void sim.state.flySecrets.delete("EDGE_SECRET"),
      (sim: ReturnType<typeof simulation>) => void (sim.state.failWrites = true)
    ]) {
      const sim = await prepared()
      breakIt(sim)

      await expect(switchOver(sim.infra, ROUTE_PATTERNS)).rejects.toThrow(/Preflight failed/)
      expect(sim.events).toEqual([])
      expect(sim.state.deployed).toBe("combined-1")
    }
  })

  it("refuses a prepared version that wasn't made from the running Worker", async () => {
    const sim = await prepared()
    sim.state.versions.set("combined-2", { kind: "combined", message: "" })
    sim.state.deployed = "combined-2"
    sim.state.served = "combined-2"

    await expect(switchOver(sim.infra, ROUTE_PATTERNS)).rejects.toThrow(/run prepare again/)
    expect(sim.events).toEqual([])
  })

  it("gives up rather than changing DNS when the new version never goes live", async () => {
    const sim = await prepared()
    sim.state.propagationProbes = Number.POSITIVE_INFINITY

    await expect(switchOver(sim.infra, ROUTE_PATTERNS)).rejects.toThrow(
      /Timed out waiting for realtime version/
    )
    expect(sim.state.customDomain).toBe(true)
    expect(sim.state.routes).toEqual([])
  })

  it("tells who serves the host from its public health alone, for everyday deploys", async () => {
    const sim = await prepared()
    expect(await servedTopology(sim.infra)).toBe("combined")

    await sim.infra.versions.deploy((await sim.infra.versions.latestTagged("cutover"))!, "test")
    sim.state.served = sim.state.deployed
    expect(await servedTopology(sim.infra)).toBe("mixed")

    sim.state.customDomain = false
    sim.state.records.push({
      id: "r",
      type: "CNAME",
      content: "codevisor-cloud.fly.dev",
      proxied: true
    })
    expect(await servedTopology(sim.infra)).toBe("split")
  })

  it("stops after the DNS move if Fly isn't receiving the edge secret, so it can be rolled back", async () => {
    const sim = await prepared()
    sim.state.edgeRuleWorks = false

    await expect(switchOver(sim.infra, ROUTE_PATTERNS)).rejects.toThrow(/edge secret.*run rollback/)
    await rollback(sim.infra, ROUTE_PATTERNS)
    expect(await topology(sim.infra)).toBe("combined")
  })

  it("reads the custom domain's own DNS record as part of the combined topology", async () => {
    const sim = simulation()
    expect((await sim.infra.edge.hostRecords()).length).toBe(1)
    expect(await topology(sim.infra)).toBe("combined")
  })
})
