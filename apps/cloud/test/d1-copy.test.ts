import { apikey, oauthFlow, user } from "@codevisor/cloud-db/schema"
import { env } from "cloudflare:test"
import { eq } from "drizzle-orm"
import { Client } from "pg"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { copySnapshot, isIdentical, verifyCopy } from "../scripts/d1-copy/copy.ts"
import { applyReconcile, hasConflicts, planReconcile } from "../scripts/d1-copy/reconcile.ts"
import { copiedTables, type Row, type Snapshot } from "../scripts/d1-copy/tables.ts"
import { testDb } from "./database-test-support.js"

const createdAt = 1_796_000_000_000
const owner = {
  id: "user-1",
  name: "Zoë O'Brien",
  email: "zoe@example.com",
  email_verified: 1,
  image: null,
  created_at: createdAt,
  updated_at: createdAt
}
const key = {
  id: "key-1",
  config_id: "default",
  name: "mac",
  start: "abc",
  reference_id: "user-1",
  prefix: null,
  key: "hashed",
  refill_interval: null,
  refill_amount: null,
  last_refill_at: null,
  enabled: 1,
  rate_limit_enabled: 0,
  rate_limit_time_window: 86_400_000,
  rate_limit_max: 10,
  request_count: 0,
  remaining: null,
  last_request: createdAt,
  expires_at: null,
  created_at: createdAt,
  updated_at: createdAt,
  permissions: null,
  metadata: '{"deviceId":"device-1","publicKey":"pk-ünïcødé"}'
}
const flow = {
  flow_id: "flow-1",
  user_id: "user-1",
  device_id: "device-1",
  app: null,
  opens_app: 0,
  expires_at: createdAt
}
const block = { target_kind: "publisher", target: "evil.example", reason: "Abuse", created_at: 1 }

const snapshot = (tables: Record<string, Array<Row>>): Snapshot =>
  new Map([
    ...Object.entries(tables),
    ["rate_limit", [{ id: "rl", key: "ip/sign-in", count: 3, last_request: createdAt }]],
    ["d1_migrations", [{ id: 1, name: "0000_better-auth-init.sql" }]]
  ])

const exported = snapshot({
  user: [owner],
  apikey: [key],
  oauth_flow: [flow],
  plugin_blocks: [block]
})

let client: Client

beforeEach(async () => {
  client = new Client({ connectionString: env.CLOUD_DATABASE_URL })
  client.on("error", () => undefined)
  await client.connect()
  await client.query(
    `TRUNCATE ${copiedTables.map((table) => `"${table.name}"`).join(", ")} CASCADE`
  )
})

afterEach(() => client.end())

describe("copying D1 into Postgres", () => {
  it("copies every row and reads it back with Postgres types", async () => {
    await copySnapshot(client, exported)

    expect((await verifyCopy(client, exported)).every(isIdentical)).toBe(true)
    const [copied] = await testDb().select().from(user).where(eq(user.id, owner.id))
    expect(copied).toMatchObject({ emailVerified: true, createdAt: new Date(createdAt) })
    const [copiedFlow] = await testDb().select().from(oauthFlow)
    expect(copiedFlow?.opensApp).toBe(false)
  })

  it("refuses to copy into a database that already has rows", async () => {
    await copySnapshot(client, exported)

    await expect(copySnapshot(client, exported)).rejects.toThrow(/already has user rows/)
  })

  it("keeps Postgres-only release data outside the D1 snapshot", async () => {
    await client.query(`
      INSERT INTO ios_release (id, machine_id, digest, title, bundle_id, version, size, expires_at)
      VALUES ('local', 'machine', 'digest', 'Example', 'dev.example', '1', 42, 1796000000000)
    `)
    await expect(copySnapshot(client, snapshot({ ios_release: [] }))).rejects.toThrow(/ios_release/)
    await copySnapshot(client, exported)
    expect((await verifyCopy(client, exported)).every(isIdentical)).toBe(true)
    expect((await client.query("SELECT id FROM ios_release")).rows).toEqual([{ id: "local" }])
  })

  it("fails loudly on tables or values Postgres cannot hold", async () => {
    await expect(copySnapshot(client, snapshot({ legacy_table: [{ id: 1 }] }))).rejects.toThrow(
      /legacy_table/
    )
    await expect(
      copySnapshot(client, snapshot({ user: [{ ...owner, created_at: "2026-11-30" }] }))
    ).rejects.toThrow(/created_at/)
    expect((await verifyCopy(client, snapshot({}))).every(isIdentical)).toBe(true)
  })
})

describe("reconciling writes D1 took after the copy", () => {
  it("applies D1's changes, ignores usage churn, and reports real conflicts", async () => {
    await copySnapshot(client, exported)
    await testDb()
      .update(apikey)
      .set({ lastRequest: new Date(createdAt + 5_000) })
    const final = snapshot({
      user: [{ ...owner, name: "Zoë" }],
      apikey: [{ ...key, last_request: createdAt + 9_000 }],
      oauth_flow: [],
      plugin_blocks: [block, { ...block, target: "spam.example" }]
    })

    const plans = await planReconcile(client, exported, final)
    expect(hasConflicts(plans)).toBe(false)
    await applyReconcile(client, plans)

    const [renamed] = await testDb().select().from(user)
    expect(renamed?.name).toBe("Zoë")
    expect(await testDb().$count(oauthFlow)).toBe(0)
    expect(
      (await verifyCopy(client, final)).find((report) => report.table === "plugin_blocks")
    ).toMatchObject({ missing: 0, changed: 0 })

    await testDb().update(user).set({ name: "Changed in Postgres" })
    const conflicting = await planReconcile(
      client,
      final,
      snapshot({ ...tablesOf(final), user: [owner] })
    )
    expect(hasConflicts(conflicting)).toBe(true)
  })
})

const tablesOf = (source: Snapshot): Record<string, Array<Row>> =>
  Object.fromEntries([...source].map(([name, rows]) => [name, [...rows]]))
