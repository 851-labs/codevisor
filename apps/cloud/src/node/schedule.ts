import type { CloudQueries } from "@codevisor/cloud-db"
import { sql } from "drizzle-orm"

import { settleCloudChats } from "../chats/chat-settle.js"
import { eventIntervalMs, runManagedEvents } from "../chats/events/event-schedule.js"
import type { CloudEnv } from "../env.js"
import { collectIOSReleases } from "../ios-releases.js"
import { notifyPluginReports } from "../plugin-reports.js"
import { forgetEndedWindows } from "../postgres-rate-limit.js"
import { accountRealtime } from "../realtime.js"
import { collectArchiveParts } from "../sandboxes/archive-parts.js"
import { collectRunnerFiles } from "../sandboxes/runner-files.js"
import {
  SANDBOX_TEND_INTERVAL_MS,
  tendAllSandboxes,
  RUNNER_RECOVERY_INTERVAL_MS,
  recoverDisconnectedRunners
} from "../sandboxes/schedule.js"

export interface Schedule {
  readonly stop: () => Promise<void>
}

export const REPORT_INTERVAL_MS = 15 * 60 * 1000

export const startSchedule = (env: CloudEnv, intervalMs = REPORT_INTERVAL_MS): Schedule => {
  const events = new AbortController()
  let delivering: Promise<void> | undefined
  const eventTimer = setInterval(() => {
    delivering ??= runManagedEvents(env, events.signal)
      .catch(logFailure)
      .finally(() => {
        delivering = undefined
      })
  }, eventIntervalMs)
  eventTimer.unref()
  let running: Promise<void> = Promise.resolve()
  const tick = () => {
    running = running.then(() => runOnce(env)).catch(logFailure)
  }
  const timer = setInterval(tick, intervalMs)
  timer.unref()
  let tending: Promise<void> = Promise.resolve()
  const tend = () => {
    tending = tending
      .then(() => tendAllSandboxes(env))
      .then(() =>
        settleCloudChats(env.DB, (userId, chatId, revision) =>
          accountRealtime(env, userId).chatChanged(chatId, revision)
        )
      )
      .catch(logFailure)
  }
  const sandboxTimer = setInterval(tend, SANDBOX_TEND_INTERVAL_MS)
  sandboxTimer.unref()
  let recovering: Promise<void> | undefined
  const recoveryTimer = setInterval(() => {
    recovering ??= recoverDisconnectedRunners(env)
      .catch(logFailure)
      .finally(() => {
        recovering = undefined
      })
  }, RUNNER_RECOVERY_INTERVAL_MS)
  recoveryTimer.unref()
  return {
    stop: async () => {
      clearInterval(eventTimer)
      events.abort()
      clearInterval(recoveryTimer)
      clearInterval(timer)
      clearInterval(sandboxTimer)
      await Promise.all([running, tending, recovering, delivering])
    }
  }
}

export const runOnce = async (env: CloudEnv): Promise<void> => {
  await env.DB.transaction(async (tx) => {
    if (!(await holdsScheduleLock(tx))) return

    await notifyPluginReports(env, tx)
    await forgetEndedWindows(tx, Date.now())
  })
  const objects = env.sandboxRuntime?.archiveObjects
  if (!objects) return
  await collectArchiveParts(env.DB, objects, Date.now())
  await collectRunnerFiles(env.DB, objects, Date.now())
  await collectIOSReleases(env.DB, objects, Date.now())
}

const scheduleLockId = 4_518_001

const holdsScheduleLock = async (db: CloudQueries): Promise<boolean> => {
  const result = await db.execute<{ locked: boolean }>(
    sql`SELECT pg_try_advisory_xact_lock(${scheduleLockId}) AS locked`
  )
  return result.rows[0]?.locked === true
}

const logFailure = (cause: unknown): void => {
  console.error("scheduled cloud work failed", cause)
}
