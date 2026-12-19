import { SANDBOX_STATEMENT_VERSION, type Sandbox } from "@codevisor/api"
import { sandboxConsent, sandboxRecord } from "@codevisor/cloud-db/schema"
import { and, eq, sql } from "drizzle-orm"

import type { CloudEnv } from "../env.js"
import { messageOf } from "./errors.js"
import { managerContext } from "./manager-context.js"
import { sandboxServices } from "./services.js"

export const SANDBOX_TEND_INTERVAL_MS = 2 * 60 * 1000

const TEND_LOCK_ID = 4_542_001
const STALLED_AFTER_MS = 30 * 60 * 1000
const IN_PROGRESS: ReadonlySet<Sandbox["state"]> = new Set([
  "creating",
  "bootstrapping",
  "syncing",
  "cloning"
])

export const tendAllSandboxes = async (env: CloudEnv): Promise<void> => {
  if (env.sandboxRuntime === undefined) return
  await env.DB.transaction(async (tx) => {
    const locked = await tx.execute<{ locked: boolean }>(
      sql`SELECT pg_try_advisory_xact_lock(${TEND_LOCK_ID}) AS locked`
    )
    if (locked.rows[0]?.locked !== true) return
    const users = await env.DB.selectDistinct({ userId: sandboxRecord.userId })
      .from(sandboxRecord)
      .innerJoin(
        sandboxConsent,
        and(
          eq(sandboxConsent.userId, sandboxRecord.userId),
          eq(sandboxConsent.statementVersion, SANDBOX_STATEMENT_VERSION)
        )
      )
    for (const { userId } of users) await tendUser(env, userId)
  })
}

const tendUser = async (env: CloudEnv, userId: string): Promise<void> => {
  const services = sandboxServices(env)
  const { deps, manager } = managerContext(env, services, userId)
  const now = services.runtime.clock.now()
  for (const sandbox of await deps.records.list()) {
    if (sandbox.setupOwner || !stalled(sandbox, now)) continue
    if (sandbox.state === "destroying") {
      await manager.resumeDestroy(sandbox.id).catch((cause: unknown) => {
        console.error(`finishing an interrupted destroy failed: ${messageOf(cause)}`)
      })
      continue
    }
    const reason =
      "Setting up was interrupted when Codevisor Cloud restarted; destroy it and create it again"
    await deps.records.put({ ...sandbox, state: "failed", error: reason })
  }
  await manager.tend().catch((cause: unknown) => {
    console.error(`tending sandboxes failed: ${messageOf(cause)}`)
  })
}

const stalled = (sandbox: Sandbox, now: number): boolean => {
  if (!IN_PROGRESS.has(sandbox.state) && sandbox.state !== "destroying") return false
  if (sandbox.state === "destroying" && sandbox.destroyingSince !== undefined) {
    return now - Date.parse(sandbox.destroyingSince) > STALLED_AFTER_MS
  }
  const moments = [
    sandbox.createdAt,
    ...(sandbox.steps ?? []).flatMap((step) => [step.startedAt, step.endedAt ?? step.startedAt])
  ]
  const latest = Math.max(
    ...moments.map((moment) => Date.parse(moment)).filter((time) => !Number.isNaN(time))
  )
  return now - latest > STALLED_AFTER_MS
}
