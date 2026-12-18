import type { RuntimeEvent } from "@codevisor/agent-runtime"
import { expect, it, vi } from "vitest"

import { managedProcesses } from "./query-process.js"
import { definition, FakeQuery, initMessage, makeProvider, payloadOf, run } from "./test-support.js"

it("ends a turn once when Claude loses a prompt before saving it", async ({ onTestFinished }) => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {})
  onTestFinished(() => {
    log.mockRestore()
  })
  const fake = new FakeQuery()
  const verify = vi.fn(async () => false)
  managedProcesses.set(fake, { hasUserMessage: verify, close: async () => {} })
  const recovery = vi.fn(async () => true)
  const events: Array<RuntimeEvent> = []
  const provider = makeProvider(fake)
  const created = run(
    provider.createSession(
      definition,
      "/tmp",
      async (event) => {
        events.push(event)
      },
      undefined,
      undefined,
      { waitForRecovery: recovery }
    )
  )
  fake.push(initMessage("sdk-session-1"))
  const { handle } = await created
  const prompt = run(handle.prompt("do work"))
  await fake.nextPrompt()
  fake.finish()
  await prompt
  const updates = events.map(payloadOf)
  const started = updates.find((event) => event.turnState === "started")
  expect(started?.turnId).toBeTypeOf("string")
  expect(fake.userMessages[0]?.uuid).toEqual(started?.turnId)
  expect(verify).toHaveBeenCalledWith(fake.options?.extraArgs?.["session-id"], started?.turnId)
  expect(recovery).not.toHaveBeenCalled()
  expect(log).toHaveBeenCalledWith(expect.stringContaining("claude_process_ended"))
  expect(updates.filter((event) => event.turnState === "ended")).toEqual([
    expect.objectContaining({
      turnId: started?.turnId,
      stopKind: "harnessFailed",
      stopDetail: expect.stringContaining("saved")
    })
  ])
})
