import { apikey } from "@codevisor/cloud-db/schema"
import { SELF } from "cloudflare:test"
import { eq } from "drizzle-orm"
import { describe, expect, it } from "vitest"

import { authed, BASE, devLogin } from "./cloud-test-support.js"
import { testDb } from "./database-test-support.js"
import { KeyBody, readJson } from "./json-test-support.js"

const machineKey = async (token: string, metadata?: object): Promise<string> => {
  const response = await SELF.fetch(`${BASE}/api/auth/api-key/create`, {
    method: "POST",
    headers: { "content-type": "application/json", ...authed(token) },
    body: JSON.stringify({ name: "machine", ...(metadata ? { metadata } : {}) })
  })
  return (await readJson(response, KeyBody)).key
}

const check = async (key: string): Promise<number> =>
  (await SELF.fetch(`${BASE}/api/machine/credential`, { headers: { "x-api-key": key } })).status

const storedRow = async () => {
  const [row] = await testDb()
    .select({ lastRequest: apikey.lastRequest, updatedAt: apikey.updatedAt })
    .from(apikey)
    .orderBy(apikey.createdAt)
  return row
}

describe("machine keys", () => {
  it("checks a key with one read and no writes", async () => {
    const key = await machineKey(await devLogin(), { deviceId: "device-1" })
    const before = await storedRow()

    expect(await check(key)).toBe(200)
    expect(await check(key)).toBe(200)

    expect(await storedRow()).toEqual(before)
  })

  it("refuses unknown, deviceless, disabled and expired keys", async () => {
    const token = await devLogin()
    const disabled = await machineKey(token, { deviceId: "device-disabled" })
    const expired = await machineKey(token, { deviceId: "device-expired" })
    await testDb()
      .update(apikey)
      .set({ enabled: false })
      .where(eq(apikey.metadata, JSON.stringify({ deviceId: "device-disabled" })))
    await testDb()
      .update(apikey)
      .set({ expiresAt: new Date(Date.now() - 1) })
      .where(eq(apikey.metadata, JSON.stringify({ deviceId: "device-expired" })))

    expect(await check("not-a-key")).toBe(401)
    expect(await check(await machineKey(token))).toBe(401)
    expect(await check(disabled)).toBe(401)
    expect(await check(expired)).toBe(401)
  })
})
