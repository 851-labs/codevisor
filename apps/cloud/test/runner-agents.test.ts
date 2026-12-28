import { CHAT_KEY_HEADER } from "@codevisor/api"
import { cloudChat, runnerWorkspace, sandboxRecord } from "@codevisor/cloud-db/schema"
import { sealSharedCredential } from "@codevisor/harness-manager/sign-ins"
import { SELF } from "cloudflare:test"
import { eq } from "drizzle-orm"
import { expect, it } from "vitest"
import { z } from "zod"

import { chatKey, finishTurn, nextCommand, sessionClient } from "./chat-command-test-support.js"
import { authed, BASE, connectMachine, devLogin } from "./cloud-test-support.js"
import { testDb } from "./database-test-support.js"

const put = (path: string, body: unknown, headers: Record<string, string>) =>
  SELF.fetch(BASE + path, {
    method: "PUT",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(body)
  })

const setup = async () => {
  const token = await devLogin()
  const machine = await connectMachine(token, "runner")
  const parent = sessionClient(machine)
  const { session, project, id } = parent
  await parent.call("open", { session, project })
  const [chat] = await testDb().select().from(cloudChat).where(eq(cloudChat.chatId, id))
  const userId = chat!.userId
  const sandboxId = crypto.randomUUID()
  const workspaceId = session.workspaceId
  const record = {
    id: sandboxId,
    deviceId: machine.deviceId,
    name: "demo",
    state: "ready",
    provider: "daytona",
    projectId: "source",
    createdAt: new Date().toISOString(),
    createdOn: "codevisor-cloud",
    workspaceId,
    runner: { projectId: project.id, accountId: "codex-account", archiveBase: "base" }
  }
  await testDb()
    .insert(sandboxRecord)
    .values({ userId, id: sandboxId, updatedAt: Date.now(), record: JSON.stringify(record) })
  await testDb()
    .insert(runnerWorkspace)
    .values({ userId, id: workspaceId, sandboxId, keyVersion: 1, sealed: "unused" })
  await testDb().update(cloudChat).set({ workspaceId }).where(eq(cloudChat.chatId, id))
  expect((await put("/api/sandbox-consent", { statementVersion: 1 }, authed(token))).ok).toBe(true)
  const signIn = async (account = "shared-claude", accessToken = "short-lived", createdAt = 1) => {
    const mac = await connectMachine(token, "mac")
    const credential = { id: crypto.randomUUID(), key: "a".repeat(43) }
    const sealed = sealSharedCredential(credential, {
      harnessId: "claude-code",
      subject: "tester",
      accessToken,
      refreshToken: "private",
      expiresAt: Date.now() + 3600_000,
      ownership: "managed"
    })
    const seeded = await SELF.fetch(BASE + "/api/machine/credentials/" + credential.id, {
      method: "POST",
      headers: { "x-api-key": mac.apiKey, "content-type": "application/json" },
      body: JSON.stringify({ action: "seed", sealed })
    })
    expect(seeded.ok).toBe(true)
    const entries = [
      {
        key: account,
        value: { id: account, harnessId: "claude-code", label: "Claude", createdAt, credential },
        timestamp: { wallMs: 1, counter: 0, deviceId: mac.deviceId }
      }
    ]
    const response = await put(
      "/api/sandbox-environment/namespaces/harness-shared-accounts",
      { entries },
      { "x-api-key": mac.apiKey }
    )
    expect(response.ok).toBe(true)
  }
  return { parent, machine, signIn, workspaceId, token }
}

const start = { action: "start", prompt: "Review this change", title: "Review", checkout: "shared" }

it("starts a Claude child on the same runner and routes follow-ups to only that child", async () => {
  const { parent, machine, signIn, workspaceId, token } = await setup()
  expect((await parent.request("agents", start)).status).toBe(409)
  await signIn()
  const result = await parent.call("agents", start)
  const { agentId } = z.object({ agentId: z.uuid() }).parse(result)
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
  expect((await child.request("agents", start)).status).toBe(403)
  expect((await parent.request("claude-token", {})).status).toBe(403)
  const other = sessionClient(machine)
  await other.call("open", {
    session: { ...parent.session, id: other.id },
    project: parent.project
  })
  expect((await other.request("agents", status)).status).toBe(404)
  const stranger = sessionClient(await connectMachine(token, "stranger"), agentId)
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
  const { parent, machine, signIn } = await setup()
  await signIn()
  const { agentId } = z.object({ agentId: z.uuid() }).parse(await parent.call("agents", start))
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
  const { parent, machine, signIn } = await setup()
  await signIn()
  const { agentId } = z.object({ agentId: z.uuid() }).parse(await parent.call("agents", start))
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
  const { parent, signIn } = await setup()
  await signIn()
  expect((await parent.request("agents", { ...start, cwd: "/tmp" })).status).toBe(400)
  const result = await parent.call("agents", { ...start, checkout: "worktree" })
  const { agentId } = z.object({ agentId: z.uuid() }).parse(result)
  expect(result).toMatchObject({
    cwd: parent.project.folderPath + "-worktrees/" + agentId,
    worktreeName: "codevisor/agent-" + agentId
  })
})

it("keeps the selected account pinned and reports a failed launch to the parent", async () => {
  const { parent, machine, signIn } = await setup()
  await signIn()
  const { agentId } = z.object({ agentId: z.uuid() }).parse(await parent.call("agents", start))
  await nextCommand(machine)
  await signIn("shared-second", "second-token", 0)
  const child = sessionClient(machine, agentId)
  expect(await child.call("claude-token", {})).toMatchObject({
    accountId: "shared-claude",
    accessToken: "short-lived"
  })
  const failed = await SELF.fetch(BASE + "/api/machine/chats/" + agentId + "/events", {
    method: "POST",
    headers: {
      "x-api-key": machine.apiKey,
      [CHAT_KEY_HEADER]: chatKey,
      "content-type": "application/json"
    },
    body: JSON.stringify({
      journal: "launch",
      after: 0,
      events: [
        { seq: 1, kind: "session.error", payload: { message: "Could not install Claude Code" } }
      ]
    })
  })
  expect(failed.status).toBe(200)
  expect(await parent.call("agents", { action: "status", agentId })).toMatchObject({
    state: "errored",
    error: "Could not install Claude Code"
  })
})
