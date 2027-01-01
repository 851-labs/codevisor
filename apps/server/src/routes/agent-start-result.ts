import type { CodevisorDatabaseService } from "@codevisor/db"

import { run } from "../server-context.js"

export interface StartResult {
  readonly status: number
  readonly body: unknown
}

interface StartRequest {
  readonly machine: string
  readonly caller: string
  readonly action: string
}

const starts = new WeakMap<CodevisorDatabaseService, Map<string, Promise<StartResult>>>()

export const startOnce = (
  db: CodevisorDatabaseService,
  key: StartRequest,
  start: () => Promise<StartResult>
): Promise<StartResult> => {
  const active = starts.get(db) ?? new Map<string, Promise<StartResult>>()
  starts.set(db, active)
  const id = JSON.stringify(key)
  const current = active.get(id)
  if (current !== undefined) return current

  const pending = replayOrStart(db, key, start).finally(() => active.delete(id))
  active.set(id, pending)
  return pending
}

const replayOrStart = async (
  db: CodevisorDatabaseService,
  key: StartRequest,
  start: () => Promise<StartResult>
): Promise<StartResult> => {
  const saved = await run(db.agentStartResult(key))
  if (saved !== undefined) return JSON.parse(saved)

  const result = await start()
  await run(db.rememberAgentStart(key, JSON.stringify(result)))
  return result
}
