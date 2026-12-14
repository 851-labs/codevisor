import { describe, expect, it } from "vitest"

import {
  conversationEventPayload,
  isRenderableWorkedEvent,
  isSessionShellEvent
} from "./event-payloads.js"
import { attributionFrom, parseAttribution, serializeAttribution } from "./prompt-attribution.js"
import { isAgentQuestion, setupQuestionPresentation } from "./setup-questions.js"

const viaZillow = { kind: "app", viewId: "view-1", plugin: "Zillow" } as const

describe("prompt attribution", () => {
  it("round-trips a valid attribution and drops anything else", () => {
    expect(parseAttribution(serializeAttribution(viaZillow))).toEqual(viaZillow)
    expect(serializeAttribution(undefined)).toBeNull()
    expect(parseAttribution(null)).toBeUndefined()
    expect(parseAttribution(undefined)).toBeUndefined()
    expect(parseAttribution("{not json")).toBeUndefined()
    expect(attributionFrom({ kind: "nonsense" })).toBeUndefined()
    expect(attributionFrom(undefined)).toBeUndefined()
  })
})

describe("question kinds", () => {
  it("tells setup and plugin questions apart from the agent's own", () => {
    const setup = { questions: [{ presentation: "computerUsePermissions" }] }
    expect(setupQuestionPresentation(setup)).toBe("computerUsePermissions")
    expect(isAgentQuestion(setup)).toBe(false)
    expect(isAgentQuestion({ questions: [{ presentation: "pluginSetup" }] })).toBe(false)
    expect(isAgentQuestion({ questions: [{ question: "Go?" }] })).toBe(true)
    expect(isAgentQuestion({ questions: "none" })).toBe(true)
    expect(setupQuestionPresentation(undefined)).toBeUndefined()
  })
})

const chunk = (payload: Record<string, unknown>) =>
  conversationEventPayload({ content: { type: "text", text: "hi" }, ...payload })

describe("conversation payloads", () => {
  it("reads streamed user and assistant chunks, and skips nested or commentary text", () => {
    expect(chunk({ sessionUpdate: "user_message_chunk", messageId: "u" })).toEqual({
      role: "user",
      text: "hi",
      messageId: "u"
    })
    expect(chunk({ sessionUpdate: "agent_message_chunk" })).toEqual({
      role: "assistant",
      text: "hi"
    })
    expect(chunk({ sessionUpdate: "agent_message_chunk", parentToolCallId: "t" })).toBeUndefined()
    expect(chunk({ sessionUpdate: "agent_message_chunk", phase: "commentary" })).toBeUndefined()
    expect(chunk({ sessionUpdate: "tool_call" })).toBeUndefined()
    expect(conversationEventPayload({ sessionUpdate: "agent_message_chunk" })).toBeUndefined()
    expect(isRenderableWorkedEvent({ sessionUpdate: "tool_call", toolCallId: "t" })).toBe(true)
  })

  it("knows which events belong in the shell log", () => {
    expect(isSessionShellEvent("session.created", {})).toBe(true)
    expect(isSessionShellEvent("session.updated", { id: "s", projectId: "p" })).toBe(true)
    expect(isSessionShellEvent("session.updated", { turnState: "started" })).toBe(false)
    expect(isSessionShellEvent("session.output", {})).toBe(false)
  })
})

describe("utf-8 length", () => {
  it("matches the encoded byte length, lone surrogates included", async () => {
    const { utf8Length } = await import("./transcript-state.js")
    for (const sample of ["", "ascii", "é", "€", "😀", "a\ud800b", "\udc00", "x\ud83d"]) {
      expect(utf8Length(sample)).toBe(new TextEncoder().encode(sample).length)
    }
  })
})
