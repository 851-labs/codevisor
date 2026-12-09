import {
  DEV_REALTIME_PUBLIC_KEYS,
  DEV_REALTIME_SIGNING_KEY,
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
  it("refuses to start on Fly without a usable sandbox secrets key, and starts with one", () => {
    const base = {
      CLOUD_DATABASE_URL: "postgres://unused",
      PUBLIC_BASE_URL: "https://cloud.example",
      FLY_APP_NAME: "codevisor-cloud"
    }

    expect(() => nodeServerConfig(base)).toThrow("SANDBOX_SECRETS_KEY is required on Fly")
    expect(() => nodeServerConfig({ ...base, SANDBOX_SECRETS_KEY: "1:too-short" })).toThrow(
      "SANDBOX_SECRETS_KEY entries must be"
    )
    expect(
      nodeServerConfig({
        ...base,
        SANDBOX_SECRETS_KEY: `1:${Buffer.alloc(32, 7).toString("base64url")}`
      }).onFly
    ).toBe(true)
    expect(nodeServerConfig({ ...base, FLY_APP_NAME: undefined }).onFly).toBe(false)
  })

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
})
