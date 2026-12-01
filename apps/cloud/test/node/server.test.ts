import {
  DEV_REALTIME_PUBLIC_KEYS,
  DEV_REALTIME_SIGNING_KEY,
  realtimeSigner,
  realtimeVerifier
} from "@codevisor/cloud-realtime"
import { describe, expect, it, onTestFinished } from "vitest"
import { z } from "zod"

import type { NodeServerConfig } from "../../src/node/config.ts"
import { nodeServerConfig } from "../../src/node/config.ts"
import { startCloudServer } from "../../src/server.ts"
import { freshDatabase } from "./node-database.ts"

const TokenBody = z.object({ token: z.string() })
const TicketBody = z.object({ ticket: z.string(), expiresAt: z.string() })
const CheckBody = z.object({
  digests: z.record(z.string(), z.string()),
  sample: z.object({ value: z.string(), signed: z.string() }).nullable(),
  sampleVerified: z.boolean().nullable()
})

const runningCloud = async (overrides: Record<string, string>) => {
  const { url } = await freshDatabase()
  const config: NodeServerConfig = nodeServerConfig({
    CLOUD_DATABASE_URL: url,
    PUBLIC_BASE_URL: "http://127.0.0.1",
    HOST: "127.0.0.1",
    PORT: "0",
    ...overrides
  })
  const cloud = await startCloudServer({ ...config, port: 0 })
  onTestFinished(() => cloud.stop())
  return cloud.url
}

describe("cloud on Node", () => {
  it("serves health, discovery, dev sign-in and realtime tickets", async () => {
    const url = await runningCloud({ DEV_AUTH: "1" })

    expect((await fetch(`${url}/health`)).status).toBe(200)
    expect(await (await fetch(`${url}/.well-known/codevisor`)).json()).toMatchObject({
      service: "codevisor-cloud"
    })
    const login = TokenBody.parse(
      await (await fetch(`${url}/dev/login`, { method: "POST" })).json()
    )
    const issued = await fetch(`${url}/api/realtime/tickets`, {
      method: "POST",
      headers: { authorization: `Bearer ${login.token}` }
    })
    const { ticket } = TicketBody.parse(await issued.json())
    expect(
      await realtimeVerifier(DEV_REALTIME_PUBLIC_KEYS).verifyConnectTicket(ticket)
    ).toMatchObject({
      kind: "app"
    })
  })

  it("rate limits sign-in attempts in Postgres when dev auth is off", async () => {
    const url = await runningCloud({
      BETTER_AUTH_SECRET: "node-server-test-secret-0123456789abcdef",
      REALTIME_SIGNING_KEY: DEV_REALTIME_SIGNING_KEY,
      RESEND_API_KEY: "re_test"
    })
    const attempt = () =>
      fetch(`${url}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://127.0.0.1" },
        body: JSON.stringify({ email: "nobody@codevisor.test", password: "wrong-password" })
      })

    const statuses: number[] = []
    for (let index = 0; index < 5; index += 1) statuses.push((await attempt()).status)

    expect(statuses).toContain(429)
  })

  it("answers the secret check on Node with digests and a session signature it can verify", async () => {
    const url = await runningCloud({
      DEV_AUTH: "1",
      BETTER_AUTH_SECRET: "node-check-auth-secret-0123456789abcdef",
      GITHUB_CLIENT_ID: "Iv1.node-check"
    })
    const check = async (sample?: unknown) => {
      const token = await realtimeSigner(DEV_REALTIME_SIGNING_KEY).opsToken({
        purpose: "secret-check",
        id: crypto.randomUUID()
      })
      const response = await fetch(`${url}/api/ops/secret-check`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          challenge: "B".repeat(43),
          ...(sample === undefined ? {} : { sample })
        })
      })
      return CheckBody.parse(await response.json())
    }

    const first = await check()
    const second = await check(first.sample)

    expect(Object.keys(first.digests).toSorted()).toEqual([
      "BETTER_AUTH_SECRET",
      "GITHUB_CLIENT_ID"
    ])
    expect(second.digests).toEqual(first.digests)
    expect(second.sampleVerified).toBe(true)
  })
})
