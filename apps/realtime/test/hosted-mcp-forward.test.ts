import { env as workerEnv } from "cloudflare:test"
import { afterEach, describe, expect, it, vi } from "vitest"

import type { RealtimeBindings } from "../src/env.js"
import { realtimeApp } from "../src/index.js"

afterEach(() => {
  vi.restoreAllMocks()
})

const post = (path: string, headers: Record<string, string> = {}) =>
  new Request(`https://cloud.codevisor.dev${path}`, {
    method: "POST",
    headers: { authorization: "Bearer token", "x-codevisor-forward": "forged", ...headers },
    body: '{"jsonrpc":"2.0"}'
  })

const env = (forwardTo?: string): RealtimeBindings => {
  const { FORWARD_MCP_TO: _turnedOn, ...dark } = workerEnv
  return forwardTo === undefined ? dark : { ...dark, FORWARD_MCP_TO: forwardTo }
}

describe("the hosted MCP's public paths", () => {
  it("are dark until the hosted MCP's origin is set", async () => {
    const sent = vi.spyOn(globalThis, "fetch")

    const response = await realtimeApp.fetch(post("/mcp"), env())

    expect(response.status).toBe(404)
    expect(sent).not.toHaveBeenCalled()
  })

  it("stream to the hosted MCP with the caller's token and nothing it could forge", async () => {
    const sent = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("event: message\n\n", { status: 200 }))

    const response = await realtimeApp.fetch(post("/mcp"), env("https://codevisor-mcp.fly.dev"))
    const forwarded = sent.mock.calls[0]?.[0]

    expect(response.status).toBe(200)
    expect(await response.text()).toBe("event: message\n\n")
    expect(forwarded).toBeInstanceOf(Request)
    if (!(forwarded instanceof Request)) return
    expect(forwarded.url).toBe("https://codevisor-mcp.fly.dev/mcp")
    expect(forwarded.headers.get("authorization")).toBe("Bearer token")
    expect(forwarded.headers.get("x-codevisor-forward")).toBeNull()
    expect(forwarded.headers.get("x-forwarded-host")).toBe("cloud.codevisor.dev")
    expect(await forwarded.text()).toBe('{"jsonrpc":"2.0"}')
  })

  it("answer 503 when the hosted MCP can't be reached", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("connection refused"))

    const response = await realtimeApp.fetch(
      new Request("https://cloud.codevisor.dev/.well-known/oauth-protected-resource/mcp"),
      env("https://codevisor-mcp.fly.dev")
    )

    expect(response.status).toBe(503)
    expect(response.headers.get("retry-after")).toBe("5")
  })
})
