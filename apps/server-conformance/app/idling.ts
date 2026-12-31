import type { CodevisorServerServices } from "@codevisor/server/src/server-context-types.js"
import { listEvents } from "@codevisor/server/src/test-support.js"

const LOOK_MS = 25
const SETUP_STARTS_WITHIN_MS = 1_200
const LONGEST_WAIT_MS = 6_000
const FINISHED = new Set(["completed", "failed"])

export const worktreeSetupsIdle = async (services: CodevisorServerServices): Promise<void> => {
  const startedAt = Date.now()
  while (Date.now() - startedAt < LONGEST_WAIT_MS) {
    await new Promise((resolve) => setTimeout(resolve, LOOK_MS))
    if (Date.now() - startedAt > SETUP_STARTS_WITHIN_MS && hasNoOpenSetup(services)) return
  }
}

const hasNoOpenSetup = (services: CodevisorServerServices): boolean => {
  const states = new Map<string, string>()
  for (const event of listEvents(services)) {
    if (event.kind === "worktree.setup") states.set(event.subjectId, stateOf(event.payload))
  }
  return [...states.values()].every((state) => FINISHED.has(state))
}

const stateOf = (payload: unknown): string => {
  if (typeof payload !== "object" || payload === null || !("state" in payload)) return ""
  return String(payload.state)
}

const QUIET_MS = 1_200

export const archiveJobs = (services: CodevisorServerServices) => {
  const idle = async (): Promise<void> => {
    const startedAt = Date.now()
    let known = -1
    let quietSince = Date.now()
    while (Date.now() - startedAt < LONGEST_WAIT_MS && Date.now() - quietSince < QUIET_MS) {
      await new Promise((resolve) => setTimeout(resolve, LOOK_MS))
      const count = listEvents(services).length
      if (count !== known) quietSince = Date.now()
      known = count
    }
  }
  return { idle, jobsFinished: idle }
}
