import { HOSTED_MCP_PATH } from "@codevisor/cloud-realtime"
import { Hono } from "hono"

import { forwardedRequest } from "./cloud-forward.js"
import type { RealtimeBindings } from "./env.js"

const RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource"
const HEADER_TIMEOUT_MS = 30_000

export const HOSTED_MCP_PATHS: ReadonlyArray<string> = [
  HOSTED_MCP_PATH,
  RESOURCE_METADATA_PATH,
  `${RESOURCE_METADATA_PATH}${HOSTED_MCP_PATH}`
]

export const hostedMcpForward = new Hono<{ Bindings: RealtimeBindings }>()

for (const path of HOSTED_MCP_PATHS) {
  hostedMcpForward.all(path, async (c) => {
    const origin = c.env.FORWARD_MCP_TO ?? ""
    if (origin === "") return c.json({ error: "not found" }, 404)

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), HEADER_TIMEOUT_MS)
    try {
      const response = await fetch(forwardedRequest(c.req.raw, origin, undefined, {}), {
        signal: controller.signal
      })
      return new Response(response.body, response)
    } catch {
      return c.json(
        { error: "Codevisor's MCP is temporarily unavailable. Try again in a moment." },
        503,
        { "retry-after": "5", "cache-control": "no-store" }
      )
    } finally {
      clearTimeout(timer)
    }
  })
}
