import { describe, expect, it } from "vitest"

import { isCloudflare, withTrustedEdgeHeaders } from "../../src/node/edge-headers.ts"

const cloudflarePeer = { socket: "10.0.0.1", onFly: true }
const edgeSecret = "edge-secret-0123456789abcdef"

const request = (headers: Record<string, string>) =>
  new Request("https://cloud.test/api/auth/sign-in/email", {
    headers: { "cf-connecting-ip": "1.2.3.4", "cf-ipcontinent": "EU", ...headers }
  })

describe("Cloudflare edge headers", () => {
  it("keeps Cloudflare's client headers for requests our zone forwarded, and drops the secret", () => {
    const trusted = withTrustedEdgeHeaders(
      request({ "fly-client-ip": "172.70.1.1", "x-codevisor-edge": edgeSecret }),
      { proxy: "cloudflare", edgeSecret },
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
        { proxy: "cloudflare", edgeSecret },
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
      { proxy: "cloudflare", edgeSecret },
      cloudflarePeer
    )
    expect(direct.headers.get("cf-connecting-ip")).toBe("9.9.9.9")

    const selfHosted = withTrustedEdgeHeaders(
      request({}),
      { proxy: "none", edgeSecret: undefined },
      { socket: "::ffff:10.0.0.7", onFly: false }
    )
    expect(selfHosted.headers.get("cf-connecting-ip")).toBe("10.0.0.7")
  })

  it("knows Cloudflare's published ranges", () => {
    expect(isCloudflare("104.16.0.1")).toBe(true)
    expect(isCloudflare("2606:4700::1")).toBe(true)
    expect(isCloudflare("8.8.8.8")).toBe(false)
  })
})
