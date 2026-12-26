import { createServer } from "node:http"

import { SharedCredentialError } from "@codevisor/harness-manager"
import { describe, expect, it, onTestFinished, vi } from "vitest"

import { listeningPort } from "../test-support-net.js"
import { makeSharedClaudeGateway } from "./shared-claude-gateway.js"

const bundle = {
  harnessId: "claude-code",
  subject: "user",
  accessToken: "current",
  expiresAt: 10_000_000,
  ownership: "managed"
} as const
const fixture = async (options: Parameters<typeof makeSharedClaudeGateway>[0]) => {
  const gateway = makeSharedClaudeGateway(options)
  gateway.register("account", "original")
  const server = createServer((request, response) => {
    void gateway.handle(request, response, new URL(request.url!, "http://localhost"))
  })
  onTestFinished(async () => {
    gateway.close()
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const base = `http://127.0.0.1:${listeningPort(server)}/harness/claude`
  const send = (path = "/v1/messages", headers: Record<string, string> = {}) =>
    fetch(`${base}${path}`, {
      method: "POST",
      headers: {
        authorization: "Bearer original",
        "content-type": "application/json",
        "anthropic-beta": "oauth-2025-04-20",
        ...headers
      },
      body: JSON.stringify({ messages: [] })
    })
  return { gateway, send, base }
}
describe("Claude shared account gateway", () => {
  it("does not leak token errors or retry provider failures other than unauthorized", async () => {
    const f = await fixture({
      token: async () => {
        throw new Error("SECRET")
      }
    })
    const failed = await f.send()
    expect(failed.status).toBe(503)
    expect(await failed.text()).not.toContain("SECRET")
    for (const reason of ["reauthenticate", "revoked"] as const) {
      const signedOut = await fixture({
        token: async () => {
          throw new SharedCredentialError(reason)
        }
      })
      expect((await signedOut.send()).status).toBe(401)
    }
    const offline = await fixture({
      token: async () => {
        throw new SharedCredentialError("offline")
      }
    })
    expect((await offline.send()).status).toBe(503)
    const upstream = vi.fn<typeof fetch>(async () => new Response("limited", { status: 429 }))
    const g = await fixture({ token: async () => bundle, fetch: upstream })
    expect((await g.send()).status).toBe(429)
    expect(upstream).toHaveBeenCalledOnce()
  })
})
