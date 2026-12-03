import {
  isCompactPrompt,
  type AgentSessionMetadata,
  type SteerSettlement
} from "@codevisor/agent-runtime"
import type { PromptQueueItem } from "@codevisor/api"

import type { EventWrites } from "../event-writes.js"
import { run, type CodevisorServerServices, type EventFanout } from "../server-context.js"
import { botForChat } from "./bot-turns.js"
import { markAppContextsDelivered } from "./prompt-app-context.js"
import { promptInput } from "./prompt-input.js"
import { publishPromptQueue, writePromptQueue } from "./prompt-queue-publish.js"
import { answeredPendingQuestion } from "./question-replies.js"
import { ensureAgentSessionFor } from "./session-workspace.js"
import { recordUserPrompt, queuedPrompt, writeUserPrompt } from "./user-prompts.js"

export const steerClaimedPrompt = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string,
  sessionId: string,
  item: PromptQueueItem
): Promise<boolean> => {
  if (await answeredPendingQuestion(services, fanout, serverId, sessionId, item)) {
    await run(services.db.completePromptQueueItem(sessionId, item.id))
    return true
  }

  const steer = await steerIntoRunningTurn(services, fanout, serverId, sessionId, item).catch(
    () => declinedSteer
  )
  if (!steer.steered) {
    await run(services.db.releasePromptQueueItem(sessionId, item.id))
    return false
  }

  if (steer.timing === "nextStep") return holdUntilAbsorbed(services, fanout, sessionId, item)
  await recordUserPrompt(services, fanout, serverId, sessionId, queuedPrompt(item))
  await run(services.db.completePromptQueueItem(sessionId, item.id))
  if (steer.timing === "interruptsStep") await interruptRunningStep(services, steer.agentSessionId)
  return true
}

export const interruptRunningStep = (
  services: CodevisorServerServices,
  agentSessionId: string
): Promise<boolean> => {
  const interrupt = services.agents.interruptStep
  if (interrupt === undefined) return Promise.resolve(false)
  return run(interrupt(agentSessionId))
}

export const settleSteeredPrompt = (
  writes: EventWrites,
  serverId: string,
  sessionId: string,
  settlement: SteerSettlement
): void => {
  if (settlement.outcome === "dropped") {
    writes.read(writes.db.releaseSteeredPromptQueueItems(sessionId, settlement.id))
    writePromptQueue(writes, sessionId)
    return
  }
  const item = writes.read(writes.db.takeSteeredPromptQueueItem(sessionId, settlement.id))
  if (item === undefined) return

  writePromptQueue(writes, sessionId)
  writeUserPrompt(writes, serverId, sessionId, {
    ...queuedPrompt(item),
    startsTurn: settlement.startsTurn
  })
  writes.read(writes.db.completePromptQueueItem(sessionId, item.id))
}

type SteerTiming = "immediate" | "nextStep" | "interruptsStep"

interface SteerResult {
  readonly steered: boolean
  readonly timing: SteerTiming
  readonly agentSessionId: string
}

const declinedSteer: SteerResult = { steered: false, timing: "immediate", agentSessionId: "" }

const steerIntoRunningTurn = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  serverId: string,
  sessionId: string,
  item: PromptQueueItem
): Promise<SteerResult> => {
  const steer = services.agents.steer
  /* v8 ignore next */
  if (steer === undefined) return declinedSteer
  if (isCompactPrompt(item.text)) return declinedSteer

  const agentSession = await ensureAgentSessionFor(services, fanout, serverId, sessionId)
  const timing = await steerTiming(services, sessionId, agentSession)
  const prompt = await promptInput(services, sessionId, item, agentSession.skills)
  const steerId = timing === "immediate" ? undefined : item.id
  const steered = await run(steer(agentSession.sessionId, prompt.input, steerId))
  if (steered) await markAppContextsDelivered(services, sessionId, prompt.delivered)
  return { steered, timing, agentSessionId: agentSession.sessionId }
}

const steerTiming = async (
  services: CodevisorServerServices,
  sessionId: string,
  agentSession: AgentSessionMetadata
): Promise<SteerTiming> => {
  if (agentSession.steersAtNextStep !== true) return "immediate"
  if ((await botForChat(services, sessionId)) === undefined) return "nextStep"
  return "interruptsStep"
}

const holdUntilAbsorbed = async (
  services: CodevisorServerServices,
  fanout: EventFanout,
  sessionId: string,
  item: PromptQueueItem
): Promise<boolean> => {
  await run(services.db.markPromptQueueItemSteered(sessionId, item.id))
  await publishPromptQueue(services.db, fanout, sessionId)
  return true
}
