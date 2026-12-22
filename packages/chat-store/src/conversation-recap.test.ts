import { expect, it } from "vitest"

import { CONVERSATION_RECAP_MAX_CHARS, conversationRecap } from "./conversation-recap.js"

it("keeps the tail of a single oversized reply instead of losing the entire recap", () => {
  const text = "beginning" + "x".repeat(CONVERSATION_RECAP_MAX_CHARS) + "the conclusion"
  const recap = conversationRecap([
    { role: "assistant", text },
    { role: "assistant", text: " " }
  ])
  expect(recap).toContain("the conclusion")
  expect(recap).not.toContain("beginning")
  expect(recap).toContain("Assistant: …")
  expect(conversationRecap([])).toBe("")
})
