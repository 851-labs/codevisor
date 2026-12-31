import type { CodevisorDatabaseService } from "@codevisor/db"
import { run } from "@codevisor/server/src/test-support.js"

export * from "@codevisor/server/src/routes/prompt-queue.js"

const LOOK_MS = 25
const QUIET_MS = 300
const LONGEST_WAIT_MS = 6_000

export const promptRunsSettled = async (db: CodevisorDatabaseService): Promise<void> => {
  const startedAt = Date.now()
  let quietSince = startedAt
  while (Date.now() - startedAt < LONGEST_WAIT_MS && Date.now() - quietSince < QUIET_MS) {
    await new Promise((resolve) => setTimeout(resolve, LOOK_MS))
    if ((await run(db.listLiveTurnSessions)).length > 0) quietSince = Date.now()
  }
}
