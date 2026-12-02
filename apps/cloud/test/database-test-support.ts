import { connectDatabase, type CloudDatabase } from "@codevisor/cloud-db"
import * as schema from "@codevisor/cloud-db/schema"
import { env } from "cloudflare:test"
import { and, eq } from "drizzle-orm"

import type { CloudEnv } from "../src/env.js"
import { cloudRealtimeSigner, realtimeClient } from "../src/realtime.js"
import worker, { type CombinedBindings } from "./harness/worker.js"

let database: CloudDatabase | undefined

export const useTestDatabase = (connectionString: string): void => {
  database = connectDatabase(connectionString).db
}

export const testDb = (): CloudDatabase => {
  if (database === undefined) throw new Error("the test database is not set up")
  return database
}

export const testEnv = (overrides: Partial<CombinedBindings> = {}): CloudEnv => {
  const bindings: CombinedBindings = { ...env, ...overrides }
  const realtimeSigner = cloudRealtimeSigner(bindings)
  const transport = async (request: Request) => worker.fetch(request, bindings)
  return {
    ...bindings,
    DB: testDb(),
    realtimeSigner,
    realtime: realtimeClient(bindings, realtimeSigner, transport),
    rateLimitStorage: undefined
  }
}

export const appleAccountOwners = async (subject: string): Promise<string[]> => {
  const rows = await testDb()
    .select({ userId: schema.account.userId })
    .from(schema.account)
    .where(and(eq(schema.account.providerId, "apple"), eq(schema.account.accountId, subject)))
  return rows.map((row) => row.userId)
}

export const uniqueViolation = "23505"

export const insertAccount = async (
  row: Pick<typeof schema.account.$inferInsert, "id" | "accountId" | "providerId" | "userId">
): Promise<void> => {
  await testDb()
    .insert(schema.account)
    .values({ ...row, updatedAt: new Date() })
}

export const userRowCounts = async (userId: string): Promise<Record<string, number>> => {
  const db = testDb()
  const [user, session, account, apikey] = await Promise.all([
    db.$count(schema.user, eq(schema.user.id, userId)),
    db.$count(schema.session, eq(schema.session.userId, userId)),
    db.$count(schema.account, eq(schema.account.userId, userId)),
    db.$count(schema.apikey, eq(schema.apikey.referenceId, userId))
  ])
  return { user, session, account, apikey }
}

export const verificationValues = async (identifier: string): Promise<string[]> => {
  const rows = await testDb()
    .select({ value: schema.verification.value })
    .from(schema.verification)
    .where(eq(schema.verification.identifier, identifier))
  return rows.map((row) => row.value)
}

export const replaceVerificationValue = async (
  identifier: string,
  value: string
): Promise<void> => {
  await testDb()
    .update(schema.verification)
    .set({ value })
    .where(eq(schema.verification.identifier, identifier))
}

export const credentialPassword = async (email: string): Promise<string | null | undefined> => {
  const [row] = await testDb()
    .select({ password: schema.account.password })
    .from(schema.account)
    .innerJoin(schema.user, eq(schema.user.id, schema.account.userId))
    .where(and(eq(schema.user.email, email), eq(schema.account.providerId, "credential")))
  return row?.password
}
