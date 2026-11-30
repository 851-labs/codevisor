import { connectDatabase } from "./db/database.js"
import type { CloudBindings, CloudEnv } from "./env.js"

export const withRequestScope = async <T>(
  bindings: CloudBindings,
  ctx: ExecutionContext | undefined,
  handle: (env: CloudEnv, ctx: ExecutionContext | undefined) => Promise<T>
): Promise<T> => {
  const database = connectDatabase(bindings.HYPERDRIVE.connectionString)
  const background = backgroundTasks()
  const env: CloudEnv = { ...bindings, DB: database.db }
  try {
    return await handle(env, trackedContext(ctx, background.add))
  } finally {
    const closed = background.settled().then(database.close)
    if (ctx === undefined) await closed
    else ctx.waitUntil(closed)
  }
}

interface BackgroundTasks {
  readonly add: (task: Promise<unknown>) => void
  readonly settled: () => Promise<void>
}

const backgroundTasks = (): BackgroundTasks => {
  const pending: Array<Promise<unknown>> = []
  return {
    add: (task) => {
      pending.push(task.catch((cause: unknown) => console.error("background task failed", cause)))
    },
    settled: async () => {
      while (pending.length > 0) await Promise.allSettled(pending.splice(0))
    }
  }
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
