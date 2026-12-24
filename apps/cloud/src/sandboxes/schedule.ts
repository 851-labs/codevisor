import { SANDBOX_STATEMENT_VERSION, type Sandbox } from "@codevisor/api"
import type { CloudDatabase } from "@codevisor/cloud-db"
import {
  cloudChat,
  runnerWorkspace,
  sandboxConsent,
  sandboxRecord
} from "@codevisor/cloud-db/schema"
import { and, eq, isNotNull, or, sql } from "drizzle-orm"

import type { CloudEnv } from "../env.js"
import { messageOf } from "./errors.js"
import { managerContext, type ManagerContext } from "./manager-context.js"
import { sandboxServices } from "./services.js"

export const SANDBOX_TEND_INTERVAL_MS = 2 * 60 * 1000

export const RUNNER_RECOVERY_INTERVAL_MS = 10_000
const RECOVERY_LOCK_ID = 4_542_002
const TEND_LOCK_ID = 4_542_001
const STALLED_AFTER_MS = 30 * 60 * 1000
const IN_PROGRESS: ReadonlySet<Sandbox["state"]> = new Set([
  "creating",
  "bootstrapping",
  "syncing",
  "cloning"
])

export const recoverLiveRunners = async (
  db: CloudDatabase,
  context: (userId: string) => ManagerContext
) => {
  await db.transaction(async (tx) => {
    const lock = await tx.execute<{ locked: boolean }>(
      sql`select pg_try_advisory_xact_lock(${RECOVERY_LOCK_ID}) as locked`
    )
    if (!lock.rows[0]?.locked) return
    const record = sql`${sandboxRecord.record}::jsonb`
    const active = await tx
      .selectDistinct({
        userId: cloudChat.userId,
        deviceId: cloudChat.deviceId,
        id: runnerWorkspace.sandboxId
      })
      .from(cloudChat)
      .innerJoin(
        runnerWorkspace,
        and(
          eq(cloudChat.userId, runnerWorkspace.userId),
          eq(cloudChat.workspaceId, runnerWorkspace.id)
        )
      )
      .innerJoin(
        sandboxConsent,
        and(
          eq(sandboxConsent.userId, cloudChat.userId),
          eq(sandboxConsent.statementVersion, SANDBOX_STATEMENT_VERSION)
        )
      )
      .innerJoin(
        sandboxRecord,
        and(
          eq(sandboxRecord.userId, cloudChat.userId),
          eq(sandboxRecord.id, runnerWorkspace.sandboxId)
        )
      )
      .where(
        and(
          or(eq(cloudChat.turnLive, true), isNotNull(cloudChat.livePromptId)),
          sql`${record}->>'deviceId' = ${cloudChat.deviceId} and ${record}->>'state' = 'ready' and ${record}->>'power' is null and ${record} ? 'runner'`
        )
      )
    const byUser = new Map<string, typeof active>()
    for (const runner of active) {
      const runners = byUser.get(runner.userId) ?? []
      runners.push(runner)
      byUser.set(runner.userId, runners)
    }
    for (const [userId, runners] of byUser) {
      const { deps, manager } = context(userId)
      try {
        const machines = await deps.account.presences("connected")
        for (const runner of runners) {
          if (machines.some((machine) => machine.deviceId === runner.deviceId && machine.online))
            continue
          await manager
            .recoverRunner(runner.id, runner.deviceId)
            .catch((cause: unknown) =>
              deps.log(runner.id, [`Checking the disconnected runner failed: ${messageOf(cause)}`])
            )
        }
      } catch (cause) {
        console.error(`checking runner connections failed: ${messageOf(cause)}`)
      }
    }
  })
}

export const recoverDisconnectedRunners = async (env: CloudEnv) => {
  if (!env.sandboxRuntime) return
  const services = sandboxServices(env)
  await recoverLiveRunners(env.DB, (userId) => managerContext(env, services, userId))
}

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
