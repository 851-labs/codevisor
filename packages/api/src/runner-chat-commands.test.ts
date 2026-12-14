import { Schema } from "effect"
import { describe, expect, it } from "vitest"

import { RunnerChatCommand, runnerChatCommandId } from "./runner-chat-commands.js"

const decode = Schema.decodeUnknownSync(RunnerChatCommand)

describe("runner chat commands", () => {
  it("names each command by the id a retry repeats", () => {
    expect(runnerChatCommandId(decode({ type: "prompt", promptId: "p", text: "hi" }))).toBe("p")
    expect(runnerChatCommandId(decode({ type: "steer", steerId: "s", text: "go" }))).toBe("s")
    expect(runnerChatCommandId(decode({ type: "cancel", commandId: "c" }))).toBe("c")
  })

  it("refuses a command it doesn't know", () => {
    expect(() => decode({ type: "format-disk", commandId: "x" })).toThrow()
  })
})
