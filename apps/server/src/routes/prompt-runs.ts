import type { CodevisorDatabaseService } from "@codevisor/db"

const promptRuns = new WeakMap<CodevisorDatabaseService, Set<Promise<void>>>()

export const trackPromptRun = (
  db: CodevisorDatabaseService,
  task: Promise<void>
): Promise<void> => {
  const runs = promptRuns.get(db) ?? new Set<Promise<void>>()
  promptRuns.set(db, runs)
  runs.add(task)
  const remove = () => runs.delete(task)
  void task.then(remove, remove)
  return task
}

export const promptRunsSettled = async (
  ...databases: ReadonlyArray<CodevisorDatabaseService>
): Promise<void> => {
  for (;;) {
    const pending = databases.flatMap((db) => Array.from(promptRuns.get(db) ?? []))
    if (pending.length === 0) return
    await Promise.allSettled(pending)
  }
}
