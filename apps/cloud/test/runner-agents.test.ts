import { expect, it } from "vitest"

import {
  connectChatMachine,
  finishTurn,
  nextCommand,
  sessionClient,
  uploadEvents
} from "./chat-command-test-support.js"
import { agent, setupRunnerAgents, start } from "./runner-agent-test-support.js"

it("starts a child with no more rights than the mode its parent works in", async () => {
  const { parent, machine, signIn } = await setupRunnerAgents()
  await signIn()
  const childIn = async (modeId: string, harness: string, order = {}) => {
    const chosen = { seq: 1, kind: "session.updated", payload: { modeId } }
    await uploadEvents(machine, parent.id, `${modeId}-${harness}`, [chosen])
    const { agentId } = agent.parse(await parent.call("agents", { ...start, harness, ...order }))
    const child = sessionClient(machine, agentId.toUpperCase())
    const session = { ...parent.session, id: child.id, harnessId: harness }
    return child.call("open", { session, project: parent.project })
  }

  expect(await childIn("read-only", "claude-code")).toMatchObject({
    session: { configSelections: { mode: "access:ask" } }
  })
  const elsewhere = { mode: "plan" }
  expect(await childIn("agent", "claude-code", elsewhere)).toMatchObject({
    session: { configSelections: { mode: "plan" } }
  })
  const unlimited = await childIn("agent-full-access", "claude-code")
  expect(unlimited).not.toHaveProperty("session.configSelections")
})

it("starts a Claude child on the same runner and routes follow-ups to only that child", async () => {
  const { parent, machine, signIn, workspaceId, token } = await setupRunnerAgents()
  expect((await parent.request("agents", start)).status).toBe(409)
  await signIn()
  const result = await parent.call("agents", start)
  const { agentId } = agent.parse(result)
  expect(result).toMatchObject({ workspaceId, cwd: parent.project.folderPath, delivered: "sent" })
  expect(await nextCommand(machine)).toMatchObject({
    chatId: agentId,
    command: { type: "prompt", text: start.prompt }
  })
  const status = { action: "status", agentId }
  expect(await parent.call("agents", status)).toMatchObject({ state: "working" })
  const child = sessionClient(machine, agentId.toUpperCase())
  const opened = { ...parent.session, id: child.id, harnessId: "claude-code" }
  expect(await child.call("open", { session: opened, project: parent.project })).toMatchObject({
    session: { id: agentId, harnessId: "claude-code" }
  })
  expect(await child.call("claude-token", {})).toEqual({
    accountId: "shared-claude",
    accessToken: "short-lived",
    cwd: parent.project.folderPath
  })
  const unassigned = sessionClient(machine)
  expect(
    (
      await unassigned.request("open", {
        session: { ...opened, id: unassigned.id },
        project: parent.project
      })
    ).status
  ).toBe(404)
  expect(await child.call("config", { configId: "model", value: "sonnet" })).toMatchObject({
    configSelections: { model: "sonnet" }
  })
  const summary = {
    id: agentId,
    createdBy: "agent",
    createdByAgentId: parent.id,
    createdByAgentMachineId: machine.deviceId,
    harnessAccountId: "shared-claude",
    harnessId: "claude-code",
    title: start.title,
    workspaceId
  }
  expect(await sessionClient(machine, parent.project.id).call("navigation")).toEqual(
    expect.arrayContaining([expect.objectContaining(summary)])
  )
  expect(await parent.call("agents", { action: "list" })).toMatchObject([{ agentId }])
  const nested = await child.call("agents", start)
  expect(nested).toMatchObject({ harness: "claude-code", createdByAgentId: agentId })
  expect(nested).toMatchObject({ agentId: (await nextCommand(machine)).chatId })
  expect((await parent.request("claude-token", {})).status).toBe(403)
  const other = sessionClient(machine)
  await other.call("open", {
    session: { ...parent.session, id: other.id },
    project: parent.project
  })
  expect((await other.request("agents", status)).status).toBe(404)
  const foreign = await connectChatMachine(token, "stranger")
  const stranger = sessionClient(foreign, agentId)
  expect((await stranger.request("claude-token", {})).status).toBe(404)
  expect((await finishTurn(machine, agentId)).ok).toBe(true)
  expect(await parent.call("agents", status)).toMatchObject({
    state: "idle",
    lastReply: "Saved the code"
  })
  expect(
    await parent.call("agents", { action: "message", agentId, prompt: "Again" })
  ).toMatchObject({ delivered: "sent" })
  expect(await nextCommand(machine)).toMatchObject({ chatId: agentId, command: { text: "Again" } })
})

it("archives only the caller's children and keeps the transcript while blocking future work", async () => {
  const { parent, machine, signIn } = await setupRunnerAgents()
  await signIn()
  const { agentId } = agent.parse(await parent.call("agents", start))
  const child = sessionClient(machine, agentId)
  await nextCommand(machine)
  const sibling = sessionClient(machine)
  await sibling.call("open", {
    session: { ...parent.session, id: sibling.id },
    project: parent.project
  })
  expect((await child.request("archive", { callerAgentId: sibling.id })).status).toBe(404)
  expect((await parent.request("archive", {})).status).toBe(403)
  expect((await finishTurn(machine, agentId)).ok).toBe(true)
  const result = { agentId, archived: true }
  expect(await child.call("archive", { callerAgentId: parent.id.toLowerCase() })).toEqual(result)
  expect(await child.call("archive", {})).toEqual(result)
  expect(await parent.call("agents", { action: "list" })).toEqual([])
  expect(await child.call("detail")).toMatchObject({
    session: { isArchived: true },
    conversation: expect.arrayContaining([expect.objectContaining({ text: "Saved the code" })])
  })
  expect(
    (await parent.request("agents", { action: "message", agentId, prompt: "Again" })).status
  ).toBe(409)
  expect((await child.request("prompt", { text: "Again" })).status).toBe(409)
  expect((await child.request("claude-token", {})).status).toBe(409)
})

it("archiving a running helper stops it and clears queued work", async () => {
  const { parent, machine, signIn } = await setupRunnerAgents()
  await signIn()
  const { agentId } = agent.parse(await parent.call("agents", start))
  await nextCommand(machine)
  const child = sessionClient(machine, agentId)
  await parent.call("agents", { action: "message", agentId, prompt: "Next" })
  expect(await child.call("queue")).toHaveLength(1)
  expect(await child.call("archive", {})).toEqual({ agentId, archived: true })
  expect(await child.call("queue")).toEqual([])
  expect((await finishTurn(machine, agentId)).ok).toBe(true)
  expect(await child.call("agent")).toMatchObject({ state: "idle" })
  expect(await sessionClient(machine, parent.project.id).call("navigation")).toEqual(
    expect.arrayContaining([expect.objectContaining({ id: agentId, isArchived: true })])
  )
})

it("derives a separate worktree from the child ID and rejects caller-provided paths", async () => {
  const { parent, signIn } = await setupRunnerAgents()
  await signIn()
  expect((await parent.request("agents", { ...start, cwd: "/tmp" })).status).toBe(400)
  const result = await parent.call("agents", { ...start, checkout: "worktree" })
  const { agentId } = agent.parse(result)
  expect(result).toMatchObject({
    cwd: parent.project.folderPath + "-worktrees/" + agentId,
    worktreeName: "codevisor/agent-" + agentId
  })
})

it("keeps the selected account pinned and reports a failed launch to the parent", async () => {
  const { parent, machine, signIn } = await setupRunnerAgents()
  await signIn()
  const { agentId } = agent.parse(await parent.call("agents", start))
  await nextCommand(machine)
  await signIn({ account: "shared-second", accessToken: "second-token", createdAt: 0 })
  const child = sessionClient(machine, agentId)
  expect(await child.call("claude-token", {})).toMatchObject({
    accountId: "shared-claude",
    accessToken: "short-lived"
  })
  const failed = await uploadEvents(machine, agentId, "launch", [
    { seq: 1, kind: "session.error", payload: { message: "Could not install Claude Code" } }
  ])
  expect(failed.status).toBe(200)
  expect(await parent.call("agents", { action: "status", agentId })).toMatchObject({
    state: "errored",
    error: "Could not install Claude Code"
  })
})
