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

type Measure = <T>(step: string, work: () => Promise<T>) => Promise<T>

const starts = new WeakMap<CodevisorDatabaseService, Map<string, Promise<StartResult>>>()

export const startOnce = (
  db: CodevisorDatabaseService,
  key: StartRequest,
  start: () => Promise<StartResult>,
  measure: Measure
): Promise<StartResult> => {
  const active = starts.get(db) ?? new Map<string, Promise<StartResult>>()
  starts.set(db, active)
  const id = JSON.stringify(key)
  const current = active.get(id)
  if (current !== undefined) return measure("wait for existing start", () => current)

  const pending = replayOrStart(db, key, start, measure).finally(() => active.delete(id))
  active.set(id, pending)
  return pending
}

const replayOrStart = async (
  db: CodevisorDatabaseService,
  key: StartRequest,
  start: () => Promise<StartResult>,
  measure: Measure
): Promise<StartResult> => {
  const saved = await measure("read receipt", () => run(db.agentStartResult(key)))
  if (saved !== undefined) return JSON.parse(saved)

  const result = await start()
  await measure("save receipt", () => run(db.rememberAgentStart(key, JSON.stringify(result))))
  return result
}
