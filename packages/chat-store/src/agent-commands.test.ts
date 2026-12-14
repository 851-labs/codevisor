import { Effect } from "effect"
import { describe, expect, it } from "vitest"

import {
  agentStateOf,
  agentStatus,
  messageAgent,
  type AgentFacts,
  type AgentHost
} from "./agent-commands.js"

const facts: AgentFacts = {
  title: "Helper",
  errored: false,
  working: false,
  needsUser: false,
  lastReply: ""
}

const hostWith = (known: AgentFacts | undefined) => {
  const sent: Array<string> = []
  const host: AgentHost<never> = {
    facts: () => Effect.succeed(known),
    send: (_agentId, prompt) =>
      Effect.sync(() => {
        sent.push(prompt.text)
        return "queued" as const
      })
  }
  return { host, sent }
}

describe("the shared agent commands", () => {
  it("reads an agent's state from its facts, errors first", () => {
    const question = { sessionUpdate: "question" as const, questionId: "q", questions: [] }
    expect(agentStateOf({ ...facts, errored: true, working: true })).toBe("errored")
    expect(agentStateOf({ ...facts, pendingQuestion: question, working: true })).toBe(
      "waitingForUser"
    )
    expect(agentStateOf({ ...facts, needsUser: true })).toBe("waitingForUser")
    expect(agentStateOf({ ...facts, working: true })).toBe("working")
    expect(agentStateOf(facts)).toBe("idle")
  })

  it("reports status and sends messages, and refuses agents it doesn't know", () => {
    const { host, sent } = hostWith({ ...facts, lastReply: "Done" })
    expect(Effect.runSync(agentStatus(host, "a"))).toEqual({
      agentId: "a",
      title: "Helper",
      state: "idle",
      lastReply: "Done"
    })
    expect(Effect.runSync(messageAgent(host, "a", { text: "Next" }))).toEqual({
      agentId: "a",
      delivered: "queued"
    })
    expect(sent).toEqual(["Next"])
    const unknown = hostWith(undefined).host
    expect(() => Effect.runSync(agentStatus(unknown, "b"))).toThrow("Agent not found: b")
    expect(() => Effect.runSync(messageAgent(unknown, "b", { text: "x" }))).toThrow(
      "Agent not found"
    )
  })
})
