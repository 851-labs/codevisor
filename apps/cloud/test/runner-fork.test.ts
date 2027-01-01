import {
  RunnerChatStartCommand,
  SessionSummary,
  TranscriptBodyPage,
  TranscriptPage
} from "@codevisor/api"
import { cloudChat, cloudChatPart } from "@codevisor/cloud-db/schema"
import { eq } from "drizzle-orm"
import { Schema } from "effect"
import { expect, it, onTestFinished } from "vitest"

import {
  finishTurn,
  nextCommand,
  sessionClient,
  uploadEvents
} from "./chat-command-test-support.js"
import { connectMachine, disconnect } from "./cloud-test-support.js"
import { testDb } from "./database-test-support.js"
import { agent, setupRunnerAgents, start as startAgent } from "./runner-agent-test-support.js"

const decodeFork = Schema.decodeUnknownSync(
  Schema.Struct({
    session: SessionSummary,
    sourceAssignmentId: Schema.String,
    start: RunnerChatStartCommand
  })
)
const decodePage = Schema.decodeUnknownSync(TranscriptPage)
const decodeBody = Schema.decodeUnknownSync(TranscriptBodyPage)
type Client = ReturnType<typeof sessionClient>

const chatCount = (deviceId: string) => testDb().$count(cloudChat, eq(cloudChat.deviceId, deviceId))
const fork = async (source: Client) => decodeFork(await source.call("fork", {}))
const transcript = async (client: Client) => decodePage(await client.call("transcript")).items

it("forks into the assigned workspace with independent history and a fresh prompt assignment", async () => {
  const { machine, parent: source } = await setupRunnerAgents()
  const image = {
    fileId: crypto.randomUUID(),
    kind: "image",
    name: "image.png",
    mimeType: "image/png",
    sizeBytes: 42
  }
  await source.call("config", { configId: "effort", value: "high" })
  const chosen = { seq: 1, kind: "session.updated", payload: { modeId: "read-only" } }
  expect((await uploadEvents(machine, source.id, "mode", [chosen])).ok).toBe(true)
  await source.call("prompt", { text: "Save it", attachments: [image] })
  const first = await nextCommand(machine)
  expect((await finishTurn(machine, source.id)).ok).toBe(true)
  const original = await transcript(source)

  const { session, sourceAssignmentId, start } = await fork(source)
  expect(first.command).toMatchObject({ type: "prompt", assignmentId: sourceAssignmentId })
  expect(start.commandId).not.toBe(sourceAssignmentId)
  expect(session.id).not.toBe(source.id)
  expect(session).toMatchObject({
    agentSessionId: session.id,
    serverId: machine.deviceId,
    workspaceId: source.session.workspaceId,
    projectId: source.project.id,
    cwd: source.project.folderPath,
    harnessId: "codex",
    title: "Private chat (fork)",
    forkedFromAgentId: source.id,
    forkedFromAgentMachineId: machine.deviceId,
    createdBy: "user",
    configSelections: { effort: "high", mode: "read-only" },
    unreadCount: 0,
    sidebarState: "idle"
  })
  const client = sessionClient(machine, session.id)
  const history = await transcript(client)
  expect(history).toMatchObject([
    { role: "user", text: "Save it", attachments: [image] },
    { role: "assistant", text: "Saved the code" },
    { role: "user", text: "Forked from Private chat", origin: "fork" }
  ])
  for (const item of history) {
    expect(item.sessionId).toBe(session.id)
    expect(original.map((row) => row.id)).not.toContain(item.id)
  }
  expect(await client.call("events")).toMatchObject({
    events: [{ kind: "session.created", subjectId: session.id, payload: session }]
  })
  expect(await sessionClient(machine, source.project.id).call("navigation")).toContainEqual(
    expect.objectContaining({ id: session.id, forkedFromAgentId: source.id })
  )

  const nested = await fork(client)
  expect(nested.session).toMatchObject({
    title: "Private chat (fork)",
    forkedFromAgentId: session.id,
    configSelections: { mode: "read-only" }
  })
  await client.call("prompt", { text: "Continue" })
  expect(await nextCommand(machine)).toMatchObject({
    chatId: session.id,
    command: { type: "prompt", assignmentId: start.commandId, text: "Continue" }
  })
  expect((await finishTurn(machine, session.id)).ok).toBe(true)
  expect((await transcript(client)).map((item) => item.sequence)).toEqual([0, 1, 2, 3, 4])
  expect(await transcript(source)).toEqual(original)
})

it("keeps a Codex child's worktree and sign-in without giving the parent control of the fork", async () => {
  const { parent, machine, signIn } = await setupRunnerAgents()
  const account = "shared-codex"
  await signIn({ harnessId: "codex", account })
  const child = await parent.call("agents", {
    ...startAgent,
    harness: "codex",
    checkout: "worktree"
  })
  const { agentId } = agent.parse(child)
  await nextCommand(machine)
  expect((await finishTurn(machine, agentId)).ok).toBe(true)

  const { session, start } = await fork(sessionClient(machine, agentId))
  const client = sessionClient(machine, session.id)
  expect(session).toMatchObject({
    createdBy: "user",
    forkedFromAgentId: agentId,
    harnessAccountId: account,
    worktreeName: "codevisor/agent-" + agentId
  })
  expect(session.createdByAgentId).toBeUndefined()
  expect(await client.call("agent-access", {})).toMatchObject({
    kind: "agent",
    assignmentId: start.commandId,
    accountId: account,
    worktreeOwnerId: agentId,
    cwd: parent.project.folderPath + "-worktrees/" + agentId
  })
  expect((await parent.request("agents", { action: "status", agentId: session.id })).status).toBe(
    404
  )

  await testDb()
    .update(cloudChat)
    .set({ workspaceId: crypto.randomUUID() })
    .where(eq(cloudChat.chatId, agentId))
  expect((await client.request("agent-access", {})).status).toBe(403)
})

it("rejects a finished Claude chat even on the same managed runner", async () => {
  const { parent, machine, signIn } = await setupRunnerAgents()
  await signIn()
  const { agentId } = agent.parse(
    await parent.call("agents", { ...startAgent, harness: "claude-code" })
  )
  await nextCommand(machine)
  expect((await finishTurn(machine, agentId)).ok).toBe(true)

  const response = await sessionClient(machine, agentId).request("fork", {})
  expect(response.status).toBe(409)
  expect(await response.json()).toMatchObject({ error: "This agent can't fork chats" })
  expect(await chatCount(machine.deviceId)).toBe(2)
})

const body = async (client: Client, id: string, key: string, field: string) => {
  const chunks: string[] = []
  let position: number | undefined = 0
  while (position !== undefined) {
    const query = new URLSearchParams({ key, field, position: String(position) })
    const page = decodeBody(await client.call(`transcript/${id}/body?${query.toString()}`))
    chunks.push(page.text)
    position = page.nextPosition
  }
  return chunks.join("")
}

it("opens tool details and every text and tool output page using the fork's item IDs", async () => {
  const { machine, parent: source } = await setupRunnerAgents()
  await source.call("prompt", { text: "Inspect" })
  await nextCommand(machine)
  const rawOutput = { text: "x".repeat(40_000) }
  const text = "result\n".repeat(4_000)
  const uploaded = await uploadEvents(machine, source.id, "tools", [
    { seq: 1, kind: "session.updated", payload: { turnState: "started", turnId: "t" } },
    {
      seq: 2,
      kind: "session.output",
      payload: { sessionUpdate: "tool_call", toolCallId: "inspect", status: "completed", rawOutput }
    },
    {
      seq: 3,
      kind: "session.output",
      payload: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } }
    },
    {
      seq: 4,
      kind: "session.updated",
      payload: { turnState: "ended", turnId: "t", stopReason: "end_turn" }
    }
  ])
  expect(uploaded.ok).toBe(true)

  const client = sessionClient(machine, (await fork(source)).session.id)
  const reply = (await transcript(client)).find((item) => item.role === "assistant")!
  expect(reply.textResource?.itemId).toBe(reply.id)
  expect(await body(client, reply.id, reply.textResource!.entryKey, "text")).toBe(text)
  const key = "tool:inspect"
  expect(await client.call(`transcript/${reply.id}/details`)).toMatchObject({
    entries: expect.arrayContaining([
      expect.objectContaining({
        key,
        payload: expect.objectContaining({
          detailResource: expect.objectContaining({ itemId: reply.id, entryKey: key })
        })
      })
    ])
  })
  expect(JSON.parse(await body(client, reply.id, key, "rawOutput"))).toEqual(rawOutput)
})

it("refuses empty, busy, foreign and displaced chats without creating a fork", async () => {
  const { machine, parent: source, token } = await setupRunnerAgents()
  expect((await source.request("fork", {})).status).toBe(409)
  await source.call("prompt", { text: "Work" })
  await nextCommand(machine)
  expect((await source.request("fork", {})).status).toBe(409)
  expect((await finishTurn(machine, source.id)).ok).toBe(true)

  const other = await connectMachine(token, "other")
  onTestFinished(() => disconnect(token, other.socket, "finished"))
  expect((await sessionClient(other, source.id).request("fork", {})).status).toBe(404)
  await testDb()
    .update(cloudChat)
    .set({ workspaceId: crypto.randomUUID() })
    .where(eq(cloudChat.chatId, source.id))
  expect((await source.request("fork", {})).status).toBe(403)
  expect(await chatCount(machine.deviceId)).toBe(1)
})

it("rolls back the whole fork when a stored transcript part can't be opened", async () => {
  const { machine, parent: source } = await setupRunnerAgents()
  await source.call("prompt", { text: "Work" })
  await nextCommand(machine)
  expect((await finishTurn(machine, source.id)).ok).toBe(true)
  await testDb()
    .update(cloudChatPart)
    .set({ sealed: "AAAA" })
    .where(eq(cloudChatPart.chatId, source.id))

  expect((await source.request("fork", {})).status).toBe(403)
  expect(await chatCount(machine.deviceId)).toBe(1)
})
