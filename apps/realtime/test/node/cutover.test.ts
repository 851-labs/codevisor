import { describe, expect, it } from "vitest"

import { prepare, rollback, servedTopology, switchOver, topology } from "../../ops/cutover.js"
import { REHEARSAL, ROUTE_PATTERNS, simulation } from "./simulated-infra.js"

const vars = { REALTIME_PUBLIC_KEYS: "[]", RELAY_MAP: "[]" }

const prepared = async (target = simulation().target) => {
  const sim = simulation(target)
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

  it("switches only once the realtime version is live, with the routes in place before DNS moves", async () => {
    const sim = await prepared()

    await switchOver(sim.infra, ROUTE_PATTERNS)

    expect(await topology(sim.infra)).toBe("split")
    expect(sim.events[0]).toMatch(/^deploy realtime-/)
    expect(sim.events.slice(1, 4)).toEqual(
      ROUTE_PATTERNS.map((pattern) => `create route ${pattern}`)
    )
    expect(sim.events.slice(4)).toEqual(["detach custom domain", "create CNAME to Fly"])
    expect(sim.state.dnsGaps).toEqual([1])
    expect(sim.state.served).toBe(sim.state.deployed)
  })

  it("keeps creating the CNAME while the custom domain's own record lingers after the detach", async () => {
    const sim = await prepared()
    sim.state.lingeringDomainRecord = 3

    await switchOver(sim.infra, ROUTE_PATTERNS)

    expect(await topology(sim.infra)).toBe("split")
    expect(sim.state.dnsGaps).toHaveLength(1)
  })

  it("deletes the custom domain's record itself if it outlives a short grace", async () => {
    const sim = await prepared()
    sim.state.lingeringDomainRecord = 1_000

    await switchOver(sim.infra, ROUTE_PATTERNS)

    expect(sim.events).toContain("delete the custom domain's record")
    expect(await topology(sim.infra)).toBe("split")
  })

  it("rolls back to the combined Worker it was prepared from, reattaching the domain first", async () => {
    const sim = await prepared()
    await switchOver(sim.infra, ROUTE_PATTERNS)
    sim.events.length = 0

    await rollback(sim.infra, ROUTE_PATTERNS)

    expect(await topology(sim.infra)).toBe("combined")
    expect(sim.events.slice(0, 2)).toEqual(["attach custom domain", "deploy combined-1"])
    expect(sim.state.dnsGaps).toEqual([1])
    expect(sim.state.routes).toEqual([])
    expect(sim.state.served).toBe("combined-1")
  })

  for (const fault of ["after-detach", "after-origin-record"] as const) {
    it(`reattaches the custom domain at once when the switch fails ${fault}`, async () => {
      const sim = await prepared(REHEARSAL)
      sim.state.fault = fault

      await expect(switchOver(sim.infra, ROUTE_PATTERNS)).rejects.toThrow(/custom domain is back/)
      expect(sim.state.customDomain).toBe(true)
      expect(sim.state.records).toEqual([])
      expect(sim.state.dnsGaps.every((calls) => calls <= 1)).toBe(true)

      sim.state.fault = undefined
      await rollback(sim.infra, ROUTE_PATTERNS)
      expect(await topology(sim.infra)).toBe("combined")
      expect(sim.state.served).toBe("combined-1")
    })
  }

  it("reattaches the custom domain when the CNAME can't be created at all", async () => {
    const sim = await prepared()
    sim.state.originRecordFailures = Number.POSITIVE_INFINITY

    await expect(switchOver(sim.infra, ROUTE_PATTERNS)).rejects.toThrow(/custom domain is back/)
    expect(sim.state.customDomain).toBe(true)
  })

  it("keeps trying to reattach, and says loudly what to do by hand if it can't", async () => {
    const retried = await prepared(REHEARSAL)
    retried.state.fault = "after-detach"
    retried.state.failAttaches = 2
    await expect(switchOver(retried.infra, ROUTE_PATTERNS)).rejects.toThrow(/custom domain is back/)
    expect(retried.state.customDomain).toBe(true)

    const stuck = await prepared(REHEARSAL)
    stuck.state.fault = "after-detach"
    stuck.state.failAttaches = Number.POSITIVE_INFINITY
    await expect(switchOver(stuck.infra, ROUTE_PATTERNS)).rejects.toThrow(
      /COULD NOT REATTACH cutover-test\.codevisor\.dev\. Reattach it by hand now/
    )
  })

  it("rolls back from today's incident, with the domain detached and no DNS at all", async () => {
    const sim = await prepared()
    const realtime = (await sim.infra.versions.latestTagged("cutover"))!
    await sim.infra.versions.deploy(realtime, "cutover")
    sim.state.served = realtime
    for (const pattern of ROUTE_PATTERNS) await sim.infra.edge.createRoute(pattern)
    await sim.infra.edge.detachCustomDomain("domain-1")
    await expect(sim.infra.probe.host("/health")).rejects.toThrow(/ENOTFOUND/)
    sim.events.length = 0

    await rollback(sim.infra, ROUTE_PATTERNS)

    expect(sim.events[0]).toBe("attach custom domain")
    expect(await topology(sim.infra)).toBe("combined")
    expect(sim.state.routes).toEqual([])
    expect(sim.state.served).toBe("combined-1")
  })

  it("cleans up routes left on the combined Worker when told its version, without redeploying", async () => {
    const sim = await prepared()
    for (const pattern of ROUTE_PATTERNS) await sim.infra.edge.createRoute(pattern)
    sim.events.length = 0

    await expect(rollback(sim.infra, ROUTE_PATTERNS)).rejects.toThrow(/pass --to/)
    expect(sim.events).toEqual([])

    await rollback(sim.infra, ROUTE_PATTERNS, "combined-1")
    expect(sim.events.filter((event) => event.startsWith("deploy"))).toEqual([])
    expect(sim.state.routes).toEqual([])
  })

  it("finishes the Cloudflare side of a rollback even when the host never answers", async () => {
    const sim = await prepared()
    await switchOver(sim.infra, ROUTE_PATTERNS)
    sim.state.propagationProbes = Number.POSITIVE_INFINITY

    await expect(rollback(sim.infra, ROUTE_PATTERNS)).rejects.toThrow(/Cloudflare is rolled back/)
    expect(sim.state.customDomain).toBe(true)
    expect(sim.state.deployed).toBe("combined-1")
    expect(sim.state.routes).toEqual([])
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
