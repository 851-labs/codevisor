import { describe, expect, it } from "vitest"

import { acmeChallenge } from "../../ops/fly.js"

describe("Fly certificate challenge", () => {
  it("reads the DNS-01 record from flyctl's certificate JSON", () => {
    const certificate = {
      hostname: "cloud.codevisor.dev",
      configured: false,
      status: "Awaiting configuration",
      dns_requirements: {
        a: ["66.241.124.1"],
        aaaa: ["2a09:8280:1::1"],
        cname: "codevisor-cloud.fly.dev",
        acme_challenge: {
          name: "_acme-challenge.cloud.codevisor.dev",
          target: "cloud.codevisor.dev.x1y2.flydns.net"
        }
      }
    }

    expect(acmeChallenge(JSON.stringify(certificate), "cloud.codevisor.dev")).toEqual({
      name: "_acme-challenge.cloud.codevisor.dev",
      target: "cloud.codevisor.dev.x1y2.flydns.net"
    })
    expect(() =>
      acmeChallenge(JSON.stringify({ hostname: "cloud.codevisor.dev" }), "cloud.codevisor.dev")
    ).toThrow(/add it by hand/)
  })
})
