import { cloudChat } from "@codevisor/cloud-db/schema"
import { eq } from "drizzle-orm"
import { expect, it } from "vitest"
import { z } from "zod"

import { nextCommand, sessionClient } from "./chat-command-test-support.js"
import { testDb } from "./database-test-support.js"
import { agent, setupRunnerAgents, start } from "./runner-agent-test-support.js"

const codex = { harnessId: "codex", account: "shared-codex", accessToken: "codex-token" } as const
const startCodex = { ...start, harness: "codex" }

it("uses a pinned Codex sign-in even when the child shares the root chat's checkout", async () => {
  const { parent, machine, signIn, workspaceId } = await setupRunnerAgents()
  const cwd = parent.project.folderPath
  expect(await parent.call("agent-access", {})).toEqual({
    kind: "root",
    harnessId: "codex",
    assignmentId: expect.any(String),
    cwd
  })

  await signIn(codex)
  const labels = { task: "review", area: "api" }
  const model = "gpt-6"
  const result = await parent.call("agents", { ...startCodex, model, labels })
  const { agentId } = agent.parse(result)
  const summary = { agentId, harness: "codex", model, labels, workspaceId, cwd, checkout: "shared" }
  expect(result).toMatchObject({ ...summary, delivered: "sent" })
  expect(result).not.toHaveProperty("accessToken")
  expect(await parent.call("agents", { action: "list" })).toMatchObject([
    { ...summary, state: "working" }
  ])

  const { command, chatId } = await nextCommand(machine)
  expect(chatId).toBe(agentId)
  const { assignmentId } = z
    .object({ type: z.literal("prompt"), assignmentId: z.uuid() })
    .parse(command)
  const child = sessionClient(machine, agentId)
  expect(await child.call("detail")).toMatchObject({
    session: {
      harnessId: "codex",
      harnessAccountId: codex.account,
      configSelections: { model },
      labels,
      createdByAgentId: parent.id
    }
  })
  expect(await child.call("transcript")).toMatchObject({
    items: expect.arrayContaining([
      expect.objectContaining({
        text: start.prompt,
        sentByAgentId: parent.id,
        sentByAgentMachineId: machine.deviceId
      })
    ])
  })

  await signIn({ ...codex, account: "shared-new", accessToken: "new", createdAt: 0 })
  expect(await child.call("agent-access", {})).toEqual({
    kind: "agent",
    harnessId: "codex",
    accountId: codex.account,
    accessToken: codex.accessToken,
    organizationId: "org",
    planType: "team",
    assignmentId,
    cwd
  })
  expect((await child.request("claude-token", {})).status).toBe(403)
})

it("shares the caller's worktree across harnesses and creates nested worktrees beside it", async () => {
  const { parent, signIn, machine } = await setupRunnerAgents()
  await signIn(codex)
  await signIn()
  const owner = agent.parse(await parent.call("agents", { ...startCodex, checkout: "worktree" }))
  const cwd = parent.project.folderPath + "-worktrees/" + owner.agentId
  const child = sessionClient(machine, owner.agentId)
  expect(await child.call("agent-access", {})).toMatchObject({
    cwd,
    worktreeOwnerId: owner.agentId
  })

  const shared = await child.call("agents", { ...start, harness: "claude-code", model: "sonnet" })
  const helper = sessionClient(machine, agent.parse(shared).agentId)
  expect(shared).toMatchObject({
    cwd,
    checkout: "shared",
    worktreeName: "codevisor/agent-" + owner.agentId,
    model: "sonnet"
  })
  expect(await helper.call("agent-access", {})).toMatchObject({
    harnessId: "claude-code",
    accountId: "shared-claude",
    worktreeOwnerId: owner.agentId,
    cwd
  })

  const isolated = await helper.call("agents", { ...startCodex, checkout: "worktree" })
  const { agentId } = agent.parse(isolated)
  expect(await sessionClient(machine, agentId).call("agent-access", {})).toMatchObject({
    cwd: parent.project.folderPath + "-worktrees/" + agentId,
    worktreeOwnerId: agentId,
    accountId: codex.account
  })
  expect(isolated).toMatchObject({ worktreeName: "codevisor/agent-" + agentId })
})

it("limits nested Codex follow-ups and archive to the immediate Claude parent", async () => {
  const { parent, machine, signIn } = await setupRunnerAgents()
  await signIn()
  const child = sessionClient(machine, agent.parse(await parent.call("agents", start)).agentId)
  expect((await child.request("agents", startCodex)).status).toBe(409)
  await signIn(codex)
  const { agentId } = agent.parse(await child.call("agents", startCodex))
  const helper = sessionClient(machine, agentId)
  const status = { action: "status", agentId }
  const message = { action: "message", agentId, prompt: "Check the fix" }

  expect(await parent.call("agents", { action: "list" })).toMatchObject([{ agentId: child.id }])
  expect((await parent.request("agents", status)).status).toBe(404)
  expect((await parent.request("agents", message)).status).toBe(404)
  expect((await helper.request("archive", { callerAgentId: parent.id })).status).toBe(404)

  expect(await child.call("agents", { action: "list" })).toMatchObject([{ agentId }])
  expect(await child.call("agents", status)).toMatchObject({ state: "working", harness: "codex" })
  expect(await child.call("agents", message)).toMatchObject({
    delivered: "queued",
    harness: "codex"
  })
  expect(await helper.call("queue")).toMatchObject([
    { text: message.prompt, sentByAgentId: child.id, sentByAgentMachineId: machine.deviceId }
  ])

  expect(await helper.call("archive", { callerAgentId: child.id })).toEqual({
    agentId,
    archived: true
  })
  expect(await child.call("agents", { action: "list" })).toEqual([])
  expect(await child.call("agents", status)).toMatchObject({ archived: true, state: "idle" })
  expect((await child.request("agents", message)).status).toBe(409)
  expect((await helper.request("agents", start)).status).toBe(409)
  expect((await helper.request("agent-access", {})).status).toBe(409)
})

it("denies nested access after an ancestor leaves the managed workspace", async () => {
  const { parent, machine, signIn } = await setupRunnerAgents()
  await signIn()
  const child = sessionClient(machine, agent.parse(await parent.call("agents", start)).agentId)
  const { agentId } = agent.parse(await child.call("agents", start))
  const helper = sessionClient(machine, agentId)
  expect(await helper.call("claude-token", {})).toMatchObject({ accessToken: "short-lived" })

  await testDb().update(cloudChat).set({ workspaceId: null }).where(eq(cloudChat.chatId, parent.id))
  expect((await helper.request("claude-token", {})).status).toBe(403)
  expect((await helper.request("agent-access", {})).status).toBe(403)
  expect((await helper.request("agents", start)).status).toBe(403)
  expect((await helper.request("archive", { callerAgentId: child.id })).status).toBe(403)
})

it("rejects unsupported harnesses, malformed labels and attempts to override assignment", async () => {
  const { parent } = await setupRunnerAgents()
  for (const fields of [
    { harness: "other" },
    { labels: { priority: 1 } },
    { harnessAccountId: "shared-other" },
    { createdByAgentId: crypto.randomUUID() },
    { worktreeOwnerId: crypto.randomUUID() }
  ]) {
    expect((await parent.request("agents", { ...startCodex, ...fields })).status).toBe(400)
  }
})

it("refuses a Codex account whose sealed credential belongs to Claude", async () => {
  const { parent, signIn, machine } = await setupRunnerAgents()
  await signIn({ ...codex, credentialHarness: "claude-code" })
  const { agentId } = agent.parse(await parent.call("agents", startCodex))
  expect((await sessionClient(machine, agentId).request("agent-access", {})).status).toBe(403)
})
