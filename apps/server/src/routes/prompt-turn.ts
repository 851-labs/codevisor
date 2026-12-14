import {
  run,
  swallowError,
  type CodevisorServerServices,
  type PromptTurnRelease,
  type RouteState
} from "../server-context.js"

export interface PromptTurn {
  readonly harnessId: string | undefined
  readonly release: () => void
  readonly isReleased: () => boolean
  readonly runs: (queueItemId: string) => void
}

export const releasePromptTurn = (
  routeState: RouteState,
  sessionId: string,
  queueItemIds: ReadonlyArray<string>
): void => {
  const turn = routeState.promptTurnReleases.get(sessionId)
  if (turn?.queueItemId !== undefined && queueItemIds.includes(turn.queueItemId)) turn.release()
}

export const beginPromptTurn = async (
  services: CodevisorServerServices,
  routeState: RouteState,
  sessionId: string
): Promise<PromptTurn> => {
  let harnessId: string | undefined
  let released = false
  const release = (): void => {
    if (released) return
    released = true
    if (routeState.promptTurnReleases.get(sessionId) === entry) {
      routeState.promptTurnReleases.delete(sessionId)
    }
    /* v8 ignore next */
    if (harnessId !== undefined) services.lifecycle?.notifyTurnEnded(harnessId)
  }
  const entry: PromptTurnRelease = { release }
  routeState.promptTurnReleases.set(sessionId, entry)
  const summary = await run(services.db.getSessionSummary(sessionId)).catch(swallowError)
  if (!released && summary !== undefined) {
    harnessId = summary.harnessId
    services.lifecycle?.notifyTurnStarted(harnessId)
  }
  return {
    harnessId,
    isReleased: () => released,
    release,
    runs: (queueItemId) => {
      entry.queueItemId = queueItemId
    }
  }
}

const turnStartSnapshotBudgetMs = 2_000

export const recordTurnStart = async (
  services: CodevisorServerServices,
  sessionId: string
): Promise<void> => {
  const { cwd } = await run(services.db.getSessionSummary(sessionId))
  /* v8 ignore next */
  if (cwd === undefined) return
  const env = await services.checkouts.gitEnvironment()
  const signal =
    services.turnStartSnapshotDeadline?.() ?? AbortSignal.timeout(turnStartSnapshotBudgetMs)
  const expired = new Promise((resolve) => {
    signal.addEventListener("abort", resolve, { once: true })
  })
  await Promise.race([services.checkouts.recordTurnStartSnapshot(cwd, { env, signal }), expired])
}
