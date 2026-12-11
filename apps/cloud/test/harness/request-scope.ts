import { connectDatabase } from "@codevisor/cloud-db"
import type { RealtimeTransport } from "@codevisor/cloud-realtime"

import type { CloudBindings, CloudEnv } from "../../src/env.js"
import { postgresRateLimitStorage } from "../../src/postgres-rate-limit.js"
import { cloudRealtimeSigner, realtimeClient } from "../../src/realtime.js"
import { testSandboxRuntime } from "./sandbox-runtime.js"

export const withRequestScope = async <T>(
  bindings: CloudBindings,
  connectionString: string,
  realtime: RealtimeTransport,
  ctx: ExecutionContext | undefined,
  handle: (env: CloudEnv, ctx: ExecutionContext | undefined) => Promise<T>
): Promise<T> => {
  const database = connectDatabase(connectionString)
  const pending: Array<Promise<unknown>> = []
  const realtimeSigner = cloudRealtimeSigner(bindings)
  const env: CloudEnv = {
    ...bindings,
    DB: database.db,
    realtimeSigner,
    realtime: realtimeClient(bindings, realtimeSigner, realtime),
    rateLimitStorage: postgresRateLimitStorage(database.db),
    sandboxRuntime: testSandboxRuntime
  }
  try {
    return await handle(
      env,
      trackedContext(ctx, (task) => pending.push(task.catch(logFailure)))
    )
  } finally {
    const closed = settle(pending).then(database.close)
    if (ctx === undefined) await closed
    else ctx.waitUntil(closed)
  }
}

const settle = async (pending: Array<Promise<unknown>>): Promise<void> => {
  while (pending.length > 0) await Promise.allSettled(pending.splice(0))
}

const logFailure = (cause: unknown): void => {
  console.error("background task failed", cause)
}

const trackedContext = (
  ctx: ExecutionContext | undefined,
  waitUntil: (task: Promise<unknown>) => void
): ExecutionContext | undefined => {
  if (ctx === undefined) return undefined

  return new Proxy(ctx, {
    get: (target, property) => {
      if (property === "waitUntil") return waitUntil
      const value: unknown = Reflect.get(target, property)
      return typeof value === "function" ? value.bind(target) : value
    }
  })
}
