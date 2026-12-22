import { hmacSha256Hex, routeKeyOf } from "@codevisor/realtime/src/webhook-relay.js"
import { env } from "cloudflare:test"
import { it, expect } from "vitest"

import { githubInboxKeys } from "../src/github-inbox.js"
import { BASE } from "./cloud-test-support.js"
import worker from "./harness/worker.js"
import {
  newInboxMachine,
  nextInboxItem,
  openWebhookItem,
  provisionTestInbox,
  subscribe,
  signUpUser,
  postWebhook,
  queuedCount
} from "./inbox-test-support.js"

const request = async (url: string, init?: RequestInit) => {
  if (url.endsWith("/public") && new Headers(init?.headers).get("authorization") === "Bearer user")
    return Response.json({ id: 314 })
  return new Response(null, { status: 404 })
}
it("only registers repository IDs GitHub returns to this account", async () => {
  expect(
    await githubInboxKeys({ token: "user", repos: ["demo/public", "demo/private"] }, request)
  ).toEqual([await routeKeyOf("314")])
  expect(await githubInboxKeys({ keys: [await routeKeyOf("314")] }, request)).toEqual([])
})

it("relays only verified workflow signals for repositories accessible to the subscribed machine", async () => {
  const token = await signUpUser()
  const machine = await newInboxMachine(token)
  const inbox = await provisionTestInbox(machine.apiKey)
  await subscribe(machine, inbox.id)
  const secret = "test-github-plugin"
  const bindings = { ...env, OAUTH_CLIENT_FETCH: request, GITHUB_PLUGIN_WEBHOOK_SECRET: secret }
  const route = (body: unknown) =>
    worker.fetch(
      new Request(BASE + "/api/machine/inboxes/" + inbox.id + "/routes/github", {
        method: "PUT",
        headers: { "content-type": "application/json", "x-api-key": machine.apiKey },
        body: JSON.stringify(body)
      }),
      bindings
    )
  expect((await route({ keys: [await routeKeyOf("314")] })).status).toBe(403)
  expect((await route({ token: "user", repos: ["demo/public"] })).status).toBe(200)
  const deliver = async (repoId: number) => {
    const raw = JSON.stringify({
      installation: { id: 8 },
      repository: { id: repoId },
      action: "completed",
      workflow_run: { id: 9, name: "private workflow", conclusion: "failure" }
    })
    return worker.fetch(
      new Request(BASE + "/push/github", {
        method: "POST",
        headers: {
          "x-hub-signature-256": "sha256=" + (await hmacSha256Hex(secret, raw)),
          "x-github-event": "workflow_run",
          "x-github-delivery": "delivery-1"
        },
        body: raw
      }),
      bindings
    )
  }
  expect((await deliver(123)).status).toBe(202)
  expect(await queuedCount(token, machine.deviceId)).toBe(0)
  expect((await deliver(314)).status).toBe(202)
  const item = openWebhookItem(machine, await nextInboxItem(machine.reader))
  expect(item.headers["x-codevisor-verified-github"]).toBe("1")
  expect(JSON.parse(Buffer.from(item.body, "base64").toString())).toEqual({
    id: "delivery-1",
    repoId: 314,
    action: "completed",
    kind: "workflow_run",
    runId: 9
  })
  expect((await postWebhook(inbox.url, "{}", { "x-codevisor-verified-github": "1" })).status).toBe(
    202
  )
  const spoof = openWebhookItem(machine, await nextInboxItem(machine.reader))
  expect(spoof.headers["x-codevisor-verified-github"]).toBeUndefined()
})
