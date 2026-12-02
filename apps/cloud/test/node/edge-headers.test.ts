import { describe, expect, it } from "vitest"

import { isCloudflare, withTrustedEdgeHeaders } from "../../src/node/edge-headers.ts"

const spoofed = () =>
  new Request("https://cloud.test/api/auth/sign-in/email", {
    headers: { "cf-connecting-ip": "1.2.3.4", "cf-ipcontinent": "EU", "fly-client-ip": "9.9.9.9" }
  })

describe("Cloudflare edge headers", () => {
  it("keeps Cloudflare's client headers only for requests Cloudflare forwarded", () => {
    const fromCloudflare = withTrustedEdgeHeaders(
      new Request("https://cloud.test/", {
        headers: { "cf-connecting-ip": "1.2.3.4", "fly-client-ip": "172.70.1.1" }
      }),
      "cloudflare",
      { socket: "10.0.0.1", onFly: true }
    )
    expect(fromCloudflare.headers.get("cf-connecting-ip")).toBe("1.2.3.4")
  })

  it("replaces spoofed client headers with the real peer when the request skipped Cloudflare", () => {
    const direct = withTrustedEdgeHeaders(spoofed(), "cloudflare", {
      socket: "10.0.0.1",
      onFly: true
    })
    expect(direct.headers.get("cf-connecting-ip")).toBe("9.9.9.9")
    expect(direct.headers.has("cf-ipcontinent")).toBe(false)

    const selfHosted = withTrustedEdgeHeaders(spoofed(), "none", {
      socket: "::ffff:10.0.0.7",
      onFly: false
    })
    expect(selfHosted.headers.get("cf-connecting-ip")).toBe("10.0.0.7")
  })

  it("knows Cloudflare's published ranges", () => {
    expect(isCloudflare("104.16.0.1")).toBe(true)
    expect(isCloudflare("2606:4700::1")).toBe(true)
    expect(isCloudflare("8.8.8.8")).toBe(false)
  })
})
