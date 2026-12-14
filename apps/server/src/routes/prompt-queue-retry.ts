import { plainFailureText } from "@codevisor/agent-runtime"
import type { PromptQueueItem } from "@codevisor/api"

import {
  appendAndPublish,
  failureMessage,
  run,
  type CodevisorServerServices,
  type EventFanout
} from "../server-context.js"
import { logPromptFailure } from "./prompt-failures.js"
import { publishPromptQueue } from "./prompt-queue-publish.js"

const quickRetryDelaysMs: ReadonlyArray<number> = [250, 1_000, 4_000]
const slowRetryDelayMs = 30_000
const slowRetryLimitMs = 10 * 60_000

const retryDelayMs = (failures: number): number | undefined => {
  const quick = quickRetryDelaysMs[failures - 1]
  if (quick !== undefined) return quick
  const slowRetries = failures - quickRetryDelaysMs.length
  return slowRetries * slowRetryDelayMs <= slowRetryLimitMs ? slowRetryDelayMs : undefined
}

export class ClaimedPromptFailure extends Error {
  constructor(
    readonly item: PromptQueueItem,
    readonly failure: unknown
  ) {
    super(failureMessage(failure))
  }
}

const pause = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds).unref()
  })

const settleClaim = (
  services: CodevisorServerServices,
  sessionId: string,
  claim: ClaimedPromptFailure
): Promise<void> => run(services.db.releasePromptQueueItem(sessionId, claim.item.id))

export const retryUntilDone = async <A>(
  sessionId: string,
  task: () => Promise<A>
): Promise<A | undefined> => {
  for (let failures = 1; ; failures += 1) {
    try {
      return await task()
    } catch (cause) {
      if (failures === 1 || failures % 10 === 0) logPromptFailure(sessionId, cause)
      const delayMs = retryDelayMs(failures)
      if (delayMs === undefined) return undefined
      await pause(delayMs)
    }
  }
}

const reportUnsentQueue = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string,
  sessionId: string,
  cause: unknown
): Promise<boolean> => {
  const reason = plainFailureText(failureMessage(cause))
  try {
    await appendAndPublish(services.db, fanout, "session.error", sessionId, {
      message: `Couldn't send the next queued message: ${reason}. It's still in the queue.`,
      serverId
    })
    await publishPromptQueue(services.db, fanout, sessionId)
    return true
  } catch (failure) {
    logPromptFailure(sessionId, failure)
    return false
  }
}

const settleOrKeep = (
  services: CodevisorServerServices,
  sessionId: string,
  claim: ClaimedPromptFailure | undefined
): Promise<ClaimedPromptFailure | undefined> =>
  claim === undefined
    ? Promise.resolve(undefined)
    : settleClaim(services, sessionId, claim).then(
        () => undefined,
        () => claim
      )

const retryFailedDrain = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string,
  sessionId: string,
  drainOnce: () => Promise<void>,
  firstFailure: unknown
): Promise<void> => {
  let cause = firstFailure
  let unsettled: ClaimedPromptFailure | undefined
  for (let failures = 1; ; failures += 1) {
    if (failures === 1 || failures % 10 === 0) logPromptFailure(sessionId, cause)
    if (cause instanceof ClaimedPromptFailure) unsettled = cause
    if (failures > quickRetryDelaysMs.length) {
      unsettled = await settleOrKeep(services, sessionId, unsettled)
      if (await reportUnsentQueue(services, fanout, serverId, sessionId, cause)) return
    }
    const delayMs = retryDelayMs(failures)
    if (delayMs === undefined) return
    await pause(delayMs)
    try {
      if (unsettled !== undefined) await settleClaim(services, sessionId, unsettled)
      unsettled = undefined
      await drainOnce()
      return
    } catch (failure) {
      cause = failure
    }
  }
}

const retryingDrains = new WeakMap<CodevisorServerServices, Map<string, Promise<void>>>()

const retryingDrainsOf = (services: CodevisorServerServices): Map<string, Promise<void>> => {
  const drains = retryingDrains.get(services) ?? new Map<string, Promise<void>>()
  retryingDrains.set(services, drains)
  return drains
}

export const drainWithRetries = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string,
  sessionId: string,
  drainOnce: () => Promise<void>
): Promise<void> => {
  const drains = retryingDrainsOf(services)
  const retrying = drains.get(sessionId)
  if (retrying !== undefined) return retrying
  try {
    await drainOnce()
  } catch (cause) {
    const retry = retryFailedDrain(services, fanout, serverId, sessionId, drainOnce, cause)
    drains.set(sessionId, retry)
    try {
      await retry
    } finally {
      if (drains.get(sessionId) === retry) drains.delete(sessionId)
    }
  }
}
