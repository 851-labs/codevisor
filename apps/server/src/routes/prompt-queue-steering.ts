import type { PromptQueueItem } from "@codevisor/api"

import {
  run,
  swallowError,
  type CodevisorServerServices,
  type EventFanout
} from "../server-context.js"
import { botForChat } from "./bot-turns.js"
import { leadingEvents, mergeIntoFirst } from "./event-merging.js"
import { pendingAgentQuestion } from "./parked-questions.js"
import { steerClaimedPrompt } from "./prompt-steering.js"
import { isQueuedEvent } from "./queued-events.js"

const steerChains = new Map<string, Promise<unknown>>()

export const onSteerChain = <A>(sessionId: string, task: () => Promise<A>): Promise<A> => {
  const next = (steerChains.get(sessionId) ?? Promise.resolve()).then(task)
  const settled = next.catch(swallowError)
  steerChains.set(sessionId, settled)
  void settled.finally(() => {
    if (steerChains.get(sessionId) === settled) steerChains.delete(sessionId)
  })
  return next
}

export const steerWaitingPrompts = (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string,
  sessionId: string
): Promise<void> =>
  onSteerChain(sessionId, async () => {
    while (true) {
      const [next, ...others] = await steerable(services, sessionId)
      if (next === undefined) return
      await mergeIntoFirst(services, sessionId, leadingEvents([next, ...others]))
      if (!(await claimAndSteer(services, fanout, serverId, sessionId, next.id))) return
    }
  }).catch(swallowError)

export const steerQueuedPrompt = (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string,
  sessionId: string,
  queueItemId: string
): Promise<boolean> =>
  onSteerChain(sessionId, () => claimAndSteer(services, fanout, serverId, sessionId, queueItemId))

export const steerQueuedPromptsThrough = (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string,
  sessionId: string,
  queueItemId: string
): Promise<boolean> =>
  onSteerChain(sessionId, async () => {
    const queue = await run(services.db.listPromptQueue(sessionId))
    const messages = queue.filter((item) => !isQueuedEvent(item))
    const through = messages.findIndex((item) => item.id === queueItemId)
    for (const queued of messages.slice(0, through + 1)) {
      if (!(await claimAndSteer(services, fanout, serverId, sessionId, queued.id))) return false
    }
    return through !== -1
  })

const steerable = async (
  services: CodevisorServerServices,
  sessionId: string
): Promise<ReadonlyArray<PromptQueueItem>> => {
  const queue = await run(services.db.listPromptQueue(sessionId))
  if (queue.length === 0) return []

  const steersMessages = (await botForChat(services, sessionId)) !== undefined
  const steersEvents = (await pendingAgentQuestion(services, sessionId)) === undefined
  return queue.filter((item) => (isQueuedEvent(item) ? steersEvents : steersMessages))
}

const claimAndSteer = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string,
  sessionId: string,
  queueItemId: string
): Promise<boolean> => {
  const item = await run(services.db.claimPromptQueueItem(sessionId, queueItemId))
  /* v8 ignore next */
  if (item === undefined) return false
  return steerClaimedPrompt(services, fanout, serverId, sessionId, item)
}
