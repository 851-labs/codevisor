import { DEV_REALTIME_SIGNING_KEY, realtimeSigner } from "@codevisor/cloud-realtime"
import { env } from "cloudflare:test"
import { afterEach, beforeEach, vi } from "vitest"

import worker, { type CombinedBindings } from "../src/worker.js"

export const source = "https://worker.test"
export const target = "https://fly.test"
export const signer = realtimeSigner(DEV_REALTIME_SIGNING_KEY)

export const secrets = {
  BETTER_AUTH_SECRET: "transfer-test-auth-secret-0123456789",
  GITHUB_CLIENT_ID: "Iv1.transfer",
  GITHUB_CLIENT_SECRET: "github-transfer-secret",
  APPLE_PRIVATE_KEY: "-----BEGIN PRIVATE KEY-----\nline one\nline two\n-----END PRIVATE KEY-----",
  REALTIME_SIGNING_KEY: DEV_REALTIME_SIGNING_KEY
}

export const bindings = (overrides: Partial<CombinedBindings> = {}): CombinedBindings => ({
  ...env,
  DEV_AUTH: "",
  ...secrets,
  ...overrides
})

export const routeTo = (byOrigin: Readonly<Record<string, CombinedBindings>>): void => {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const destination = byOrigin[new URL(request.url).origin]
    if (destination === undefined) throw new Error(`no test route for ${request.url}`)
    return worker.fetch(request, destination)
  })
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date("2026-12-10T00:00:00Z"))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
