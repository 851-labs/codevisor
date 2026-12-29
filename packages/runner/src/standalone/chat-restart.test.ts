import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { HttpFailure } from "@codevisor/machine-routes"
import { expect, it, onTestFinished, vi } from "vitest"

import { openChatBindings } from "./chat-bindings.js"
import { makeChatCommands } from "./chat-commands.js"
import { recordingRuntime } from "./recording-runtime.test-support.js"

it("survives a Cloud outage during resume without replaying the prompt or loading twice", async () => {
  const dir = mkdtempSync(join(tmpdir(), "resume-"))
  onTestFinished(() => {
    vi.useRealTimers()
    rmSync(dir, { recursive: true, force: true })
  })
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  const bindings = openChatBindings(dir)
  bindings.set("chat", {
    agentSessionId: "session",
    promptId: "prompt",
    resumeForUpdate: true,
    harnessId: "codex",
    cwd: "/project",
    assignmentId: "assignment"
  })
  bindings.set("other", {
    ...bindings.get("chat")!,
    agentSessionId: "other-session",
    promptId: "other-prompt"
  })
  const { runtime, calls } = recordingRuntime()
  let available = false
  const controls = async (id: string) => {
    if (id === "chat" && !available) throw new HttpFailure(503, "Unavailable")
    return {
      start: { type: "start", commandId: "assignment", cwd: "/project", harnessId: "codex" },
      hasHistory: true,
      goal: null,
      modeId: null
    }
  }
  const commands = makeChatCommands({
    bindings,
    runtime,
    sessionRequest: controls,
    recover: async () => undefined,
    sink: () => () => {},
    log: () => {}
  })
  const recovered = commands.settleLostTurns()
  await vi.advanceTimersByTimeAsync(120_000)
  expect(openChatBindings(dir).get("chat")?.resumeForUpdate).toBe(true)
  expect(calls).toEqual(["load other-session"])
  available = true
  await vi.advanceTimersToNextTimerAsync()
  await recovered
  expect(calls).toEqual(["load other-session", "load session"])
  expect(openChatBindings(dir).get("chat")?.resumeForUpdate).toBeUndefined()
})
