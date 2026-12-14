import type { AgentState, AgentStatus, QuestionPayload } from "@codevisor/api"
import { Effect } from "effect"

export interface AgentFacts {
  readonly title: string
  readonly errored: boolean
  readonly working: boolean
  readonly needsUser: boolean
  readonly pendingQuestion?: QuestionPayload | undefined
  readonly lastReply: string
}

export interface AgentPrompt {
  readonly text: string
}

export interface AgentHost<E> {
  readonly facts: (agentId: string) => Effect.Effect<AgentFacts | undefined, E>
  readonly send: (agentId: string, prompt: AgentPrompt) => Effect.Effect<"sent" | "queued", E>
}

export class UnknownAgent extends Error {
  override readonly name = "UnknownAgent"

  constructor(readonly agentId: string) {
    super(`Agent not found: ${agentId}`)
  }
}

export const agentStateOf = (facts: Omit<AgentFacts, "title" | "lastReply">): AgentState => {
  if (facts.errored) return "errored"
  if (facts.pendingQuestion !== undefined || facts.needsUser) return "waitingForUser"
  if (facts.working) return "working"
  return "idle"
}

export const agentStatusOf = (agentId: string, facts: AgentFacts): AgentStatus => ({
  agentId,
  title: facts.title,
  state: agentStateOf(facts),
  ...(facts.lastReply.length === 0 ? {} : { lastReply: facts.lastReply }),
  ...(facts.pendingQuestion === undefined ? {} : { pendingQuestion: facts.pendingQuestion })
})

export const agentStatus = <E>(host: AgentHost<E>, agentId: string) =>
  Effect.gen(function* () {
    const facts = yield* host.facts(agentId)
    if (facts === undefined) return yield* Effect.die(new UnknownAgent(agentId))
    return agentStatusOf(agentId, facts)
  })

export const messageAgent = <E>(host: AgentHost<E>, agentId: string, prompt: AgentPrompt) =>
  Effect.gen(function* () {
    if ((yield* host.facts(agentId)) === undefined)
      return yield* Effect.die(new UnknownAgent(agentId))
    return { agentId, delivered: yield* host.send(agentId, prompt) }
  })
