import { describe, expect, it } from "vitest"

import { isCloudflare, withTrustedEdgeHeaders } from "../../src/node/edge-headers.ts"

const cloudflarePeer = { socket: "10.0.0.1", onFly: true }
const edgeSecret = "edge-secret-0123456789abcdef"
const forwardSecret = "forward-secret-0123456789abcdef"

const request = (headers: Record<string, string>) =>
  new Request("https://cloud.test/api/auth/sign-in/email", {
    headers: { "cf-connecting-ip": "1.2.3.4", "cf-ipcontinent": "EU", ...headers }
  })

describe("Cloudflare edge headers", () => {
  it("keeps Cloudflare's client headers for requests our zone forwarded, and drops the secret", () => {
    const trusted = withTrustedEdgeHeaders(
      request({ "fly-client-ip": "172.70.1.1", "x-codevisor-edge": edgeSecret }),
      { proxy: "cloudflare", edgeSecret, forwardSecret },
      cloudflarePeer
    )

    expect(trusted.headers.get("cf-connecting-ip")).toBe("1.2.3.4")
    expect(trusted.headers.get("cf-ipcontinent")).toBe("EU")
    expect(trusted.headers.has("x-codevisor-edge")).toBe(false)
    expect(trusted.headers.get("x-codevisor-edge-trusted")).toBe("1")
  })

  it("doesn't trust another Cloudflare customer's Worker that forges the client headers", () => {
    for (const forged of [{}, { "x-codevisor-edge": "guess" }]) {
      const spoofed = withTrustedEdgeHeaders(
        request({ "fly-client-ip": "172.70.1.1", "x-codevisor-edge-trusted": "1", ...forged }),
        { proxy: "cloudflare", edgeSecret, forwardSecret },
        cloudflarePeer
      )
      expect(spoofed.headers.get("cf-connecting-ip")).toBe("172.70.1.1")
      expect(spoofed.headers.has("x-codevisor-edge-trusted")).toBe(false)
      expect(spoofed.headers.has("cf-ipcontinent")).toBe(false)
    }
  })

  it("replaces client headers with the real peer when the request skipped Cloudflare", () => {
    const direct = withTrustedEdgeHeaders(
      request({ "fly-client-ip": "9.9.9.9", "x-codevisor-edge": edgeSecret }),
      { proxy: "cloudflare", edgeSecret, forwardSecret },
      cloudflarePeer
    )
    expect(direct.headers.get("cf-connecting-ip")).toBe("9.9.9.9")

    const selfHosted = withTrustedEdgeHeaders(
      request({}),
      { proxy: "none", edgeSecret: undefined, forwardSecret: undefined },
      { socket: "::ffff:10.0.0.7", onFly: false }
    )
    expect(selfHosted.headers.get("cf-connecting-ip")).toBe("10.0.0.7")
  })

  it("takes the client's address and location from our realtime Worker when it forwards with the secret", () => {
    const forwarded = withTrustedEdgeHeaders(
      new Request("https://codevisor-cloud.fly.dev/api/auth/sign-in/email", {
        headers: {
          "fly-client-ip": "2a06:98c0:3600::103",
          "cf-connecting-ip": "2a06:98c0:3600::103",
          "x-codevisor-forward": forwardSecret,
          "x-codevisor-client-ip": "1.2.3.4",
          "x-codevisor-client-continent": "EU",
          "x-codevisor-client-latitude": "52.5"
        }
      }),
      { proxy: "cloudflare", edgeSecret, forwardSecret },
      { socket: "10.0.0.1", onFly: true }
    )

    expect(forwarded.headers.get("cf-connecting-ip")).toBe("1.2.3.4")
    expect(forwarded.headers.get("cf-ipcontinent")).toBe("EU")
    expect(forwarded.headers.get("cf-iplatitude")).toBe("52.5")
    expect(forwarded.headers.get("x-codevisor-edge-trusted")).toBe("1")
    expect(forwarded.headers.get("x-codevisor-edge-via")).toBe("worker")
    for (const name of [
      "x-codevisor-forward",
      "x-codevisor-client-ip",
      "x-codevisor-client-continent"
    ])
      expect(forwarded.headers.has(name)).toBe(false)
  })

  it("ignores forwarded client headers without the Worker's secret, even through our own zone", () => {
    for (const secret of [
      {},
      { "x-codevisor-forward": "guess" },
      { "x-codevisor-forward": edgeSecret }
    ]) {
      const forged = withTrustedEdgeHeaders(
        request({
          "fly-client-ip": "172.70.1.1",
          "x-codevisor-edge": edgeSecret,
          "x-codevisor-client-ip": "6.6.6.6",
          ...secret
        }),
        { proxy: "cloudflare", edgeSecret, forwardSecret },
        cloudflarePeer
      )
      expect(forged.headers.get("cf-connecting-ip")).toBe("1.2.3.4")
      expect(forged.headers.get("x-codevisor-edge-via")).toBe("edge")
      expect(forged.headers.has("x-codevisor-client-ip")).toBe(false)
    }

    const unset = withTrustedEdgeHeaders(
      request({
        "fly-client-ip": "9.9.9.9",
        "x-codevisor-forward": "",
        "x-codevisor-client-ip": "6.6.6.6"
      }),
      { proxy: "cloudflare", edgeSecret, forwardSecret: undefined },
      cloudflarePeer
    )
    expect(unset.headers.get("cf-connecting-ip")).toBe("9.9.9.9")
    expect(unset.headers.has("x-codevisor-edge-trusted")).toBe(false)
  })

  it("knows Cloudflare's published ranges", () => {
    expect(isCloudflare("104.16.0.1")).toBe(true)
    expect(isCloudflare("2606:4700::1")).toBe(true)
    expect(isCloudflare("8.8.8.8")).toBe(false)
  })
})
