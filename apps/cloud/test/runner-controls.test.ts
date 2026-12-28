import { toBase64Url } from "@codevisor/cloud-crypto/chat-cipher"
import { expect, it, onTestFinished } from "vitest"

import { nextCommand, sessionClient, uploadEvents } from "./chat-command-test-support.js"
import { connectMachine, devLogin } from "./cloud-test-support.js"

it("restores the assigned runner's current mode and goal from committed events", async () => {
  const token = await devLogin()
  const machine = await connectMachine(token, "controls")
  onTestFinished(() => machine.socket.close())
  const { id, call, request, session, project } = sessionClient(machine)
  await call("open", { session, project })
  await call("config", { configId: "effort", value: "high" })

  const other = await connectMachine(token, "other runner")
  onTestFinished(() => other.socket.close())
  expect((await sessionClient(other, id).request("controls")).status).toBe(404)
  expect((await request("controls", undefined, toBase64Url(new Uint8Array(32)))).status).toBe(403)
  expect(await call("controls")).toMatchObject({ hasHistory: false, modeId: null, goal: null })

  const goal = {
    objective: "Review the diff",
    status: "paused",
    tokensUsed: 100,
    tokenBudget: 500,
    timeUsedSeconds: 8,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:08Z"
  }
  const update = (journal: string, payloads: unknown[]) =>
    uploadEvents(
      machine,
      id,
      journal,
      payloads.map((payload, index) => ({
        kind: "session.updated",
        seq: index + 1,
        payload
      }))
    )
  expect((await update("before", [{ modeId: "plan" }, { goal }])).status).toBe(200)
  await call("prompt", { text: "Continue" })
  const { command } = await nextCommand(machine)
  if (command.type !== "prompt") throw new Error("Expected a prompt assignment")

  expect(await call("controls")).toMatchObject({
    start: {
      commandId: command.assignmentId,
      cwd: project.folderPath,
      harnessId: session.harnessId,
      configSelections: { effort: "high" }
    },
    hasHistory: true,
    modeId: "plan",
    goal
  })

  expect((await update("after", [{ goalCleared: true }, { modeId: "agent" }])).status).toBe(200)
  expect(await call("controls")).toMatchObject({ modeId: "agent", goal: null })
})
