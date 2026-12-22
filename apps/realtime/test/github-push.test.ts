import { env } from "cloudflare:test"
import { it, expect } from "vitest"

import { githubPush } from "../src/github-push.js"
import { hmacSha256Hex } from "../src/webhook-relay.js"

it("accepts a signed GitHub delivery and rejects any changed bytes", async () => {
  const body = JSON.stringify({
    installation: { id: 1 },
    repository: { id: 2 },
    action: "opened",
    issue: { number: 4 }
  })
  const secret = "webhook-test"
  const signature = await hmacSha256Hex(secret, body)
  const deliver = (data: string) =>
    githubPush.request(
      "/push/github",
      {
        method: "POST",
        body: data,
        headers: {
          "x-hub-signature-256": "sha256=" + signature,
          "x-github-event": "issues",
          "x-github-delivery": "test-id"
        }
      },
      { ...env, GITHUB_PLUGIN_WEBHOOK_SECRET: secret }
    )
  expect((await deliver(body + " ")).status).toBe(401)
  expect((await deliver(body)).status).toBe(202)
})
