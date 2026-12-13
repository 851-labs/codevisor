import { describe, expect, it } from "vitest"

import { endsTurn, startsTurn, transcriptOrigin, userPromptPayload } from "./prompts.js"

describe("a user's prompt as a chat event", () => {
  it("carries what was sent, who sent it and when", () => {
    const attachment = {
      fileId: "f",
      kind: "image" as const,
      name: "a.png",
      mimeType: "image/png",
      sizeBytes: 1
    }
    expect(
      userPromptPayload(
        {
          messageId: "m",
          text: "hi",
          attachments: [attachment],
          origin: "system",
          attribution: { kind: "app", viewId: "v", plugin: "Zillow" },
          sentByAgent: { agentId: "a", machineId: "mac" },
          sentAt: "earlier",
          startsTurn: true
        },
        "now"
      )
    ).toEqual({
      role: "user",
      messageId: "m",
      sentAt: "earlier",
      startsTurn: true,
      text: "hi",
      attachments: [attachment],
      origin: "event",
      attribution: { kind: "app", viewId: "v", plugin: "Zillow" },
      sentByAgentId: "a",
      sentByAgentMachineId: "mac"
    })
    expect(
      userPromptPayload(
        { messageId: "m", text: "hi", attachments: [], origin: "user", startsTurn: false },
        "now"
      )
    ).toEqual({ role: "user", messageId: "m", sentAt: "now", text: "hi" })
    expect(transcriptOrigin(undefined)).toEqual({})
  })

  it("tells turn starts and ends apart", () => {
    expect(startsTurn("session.updated", { turnState: "started" })).toBe(true)
    expect(startsTurn("session.output", { turnState: "started" })).toBe(false)
    expect(endsTurn("session.error", {})).toBe(true)
    expect(endsTurn("session.updated", { stopReason: "end_turn" })).toBe(true)
    expect(endsTurn("session.updated", { turnState: "ended" })).toBe(true)
    expect(endsTurn("session.updated", { turnState: "started" })).toBe(false)
  })
})
