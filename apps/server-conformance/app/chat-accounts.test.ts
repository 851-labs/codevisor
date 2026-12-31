import { waitFor } from "@codevisor/server/src/test-support.js"
import { expect, it } from "vitest"

import {
  signOut,
  startChat,
  startWithTwoAccounts,
  switchToWork,
  type TwoAccounts
} from "./two-accounts.js"

const TASK = {
  id: "task-1",
  description: "Wait for the machine load to drop",
  status: "running",
  taskType: "local_bash"
}

const STAYS_MS = 700

const accountOf = (running: TwoAccounts, agent: string) =>
  running.agents.loadedAgentSessions().find(({ sessionId }) => sessionId === agent)
    ?.harnessAccountId

const report = (running: TwoAccounts, agent: string, payload: Record<string, unknown>) =>
  running.agents.emit(agent, { kind: "session.updated", subjectId: agent, payload })

const openChat = async () => {
  const running = await startWithTwoAccounts()
  const { agentSessionId: agent = "" } = await startChat(running)
  expect(accountOf(running, agent)).toBe(running.personal)
  return { running, agent }
}

const replaceAccount = async (running: TwoAccounts) => {
  await signOut(running.server, running.personal)
  await switchToWork(running)
}

it("restarts an idle chat's agent on the account that replaces a signed-out one", async () => {
  const { running, agent } = await openChat()

  await replaceAccount(running)

  await waitFor(() => accountOf(running, agent) === running.work)
  expect(running.agents.loads).toContainEqual(["codex", agent, expect.any(String)])
})

it("lets an agent finish its background task before it changes accounts", async () => {
  const { running, agent } = await openChat()
  await report(running, agent, { backgroundTasks: [TASK] })

  await replaceAccount(running)
  await new Promise((resolve) => setTimeout(resolve, STAYS_MS))
  expect(accountOf(running, agent)).toBe(running.personal)

  const wake = { initiatedBy: "agent", turnId: "wake" }
  await report(running, agent, { backgroundTasks: [] })
  await report(running, agent, { ...wake, turnState: "started" })
  await report(running, agent, { ...wake, turnState: "ended", stopReason: "end_turn" })
  await waitFor(() => accountOf(running, agent) === running.work)
})
