import { randomUUID } from "node:crypto"

import { decode, Workspace, WorkspacePane } from "@codevisor/api"
import { Effect, Schema } from "effect"
import { describe, expect, it, vi } from "vitest"

import { jsonRequest, listSubjectEvents, run, waitFor } from "../test-support.js"
import { createBot, decodeBot, setUp } from "./bot-test-support.js"
import { promptRunsSettled } from "./prompt-queue.js"

describe("bot chats", () => {
  it("starts a fresh agent thread when a bot's untouched thread can no longer be resumed", async () => {
    const running = await setUp()
    await running.addProject("api-project", "api")
    const resumeFails = () =>
      vi
        .spyOn(running.agents, "loadAgentSession")
        .mockReturnValueOnce(Effect.die(new Error("no rollout found for thread id")))

    resumeFails()
    const bot = decodeBot((await createBot(running, { projectIds: ["api-project"] })).body)
    const prompt = (text: string) =>
      jsonRequest(running.server, `/v1/sessions/${bot.sessionId}/prompt`, {
        body: JSON.stringify({ text }),
        method: "POST"
      })

    expect(running.agents.creations.filter(([, cwd]) => cwd === bot.rootPath)).toHaveLength(2)

    await promptRunsSettled(running.services.db)
    await run(
      running.services.db.appendConversationItem(bot.sessionId, "assistant", undefined, "hi", false)
    )
    resumeFails()
    await prompt("after a reply")

    await waitFor(() =>
      listSubjectEvents(running.services, bot.sessionId).some(
        (event) => event.kind === "session.error"
      )
    )
    expect(running.agents.creations.filter(([, cwd]) => cwd === bot.rootPath)).toHaveLength(2)

    await jsonRequest(running.server, "/v1/sessions", {
      body: JSON.stringify({
        id: "imported-chat",
        projectId: "api-project",
        harnessId: "codex",
        origin: "imported",
        agentSessionId: "native-thread"
      }),
      method: "POST"
    })
    const creationsBefore = running.agents.creations.length
    resumeFails()
    await jsonRequest(running.server, "/v1/sessions/imported-chat/prompt", {
      body: JSON.stringify({ text: "imported" }),
      method: "POST"
    })

    await waitFor(() =>
      listSubjectEvents(running.services, "imported-chat").some(
        (event) => event.kind === "session.error"
      )
    )
    expect(running.agents.creations).toHaveLength(creationsBefore)
    expect((await run(running.services.db.getSessionSummary("imported-chat"))).agentSessionId).toBe(
      "native-thread"
    )
  })

  it("gives an agent a bot starts a chat and a folder, but no workspace of its own", async () => {
    const running = await setUp()
    await running.addProject("api-project", "api")
    const bot = decodeBot((await createBot(running, { projectIds: ["api-project"] })).body)
    const workspacesBefore = (await run(running.services.db.listWorkspaces)).length

    const started = await jsonRequest(running.server, "/v1/agents", {
      body: JSON.stringify({
        prompt: "Go",
        title: "Helper",
        checkout: "project",
        project: "api-project",
        harness: "codex",
        callerAgentId: bot.sessionId
      }),
      method: "POST"
    })

    expect(started.status).toBe(201)
    const agent = (await run(running.services.db.listSessions)).find(
      (session) => session.title === "Helper"
    )
    expect(agent).toMatchObject({ createdByAgentId: bot.sessionId, createdBy: "agent" })
    expect(agent?.workspaceId).toBeUndefined()
    expect(await run(running.services.db.listWorkspaces)).toHaveLength(workspacesBefore)
  })

  it("keeps the workspaces a bot's agents start as ordinary workspaces after the bot is deleted", async () => {
    const running = await setUp()
    await running.addProject("api-project", "api")
    const bot = decodeBot((await createBot(running, { projectIds: ["api-project"] })).body)
    const workspace = async (id: string) =>
      decode(Schema.Array(Workspace))(
        (await jsonRequest(running.server, "/v1/workspaces")).body
      ).find((candidate) => candidate.id === id)

    const created = await jsonRequest(running.server, "/v1/sessions", {
      body: JSON.stringify({
        id: "child-chat",
        projectId: "api-project",
        harnessId: "codex",
        createdBy: "agent",
        createdByAgentId: bot.sessionId,
        workspaceId: "child-ws"
      }),
      method: "POST"
    })
    const deleted = await jsonRequest(running.server, `/v1/bots/${bot.id}`, { method: "DELETE" })

    expect([created.status, deleted.status]).toEqual([201, 204])
    expect(await workspace("child-ws")).toMatchObject({ isArchived: false })
    const child = await run(running.services.db.getSessionSummary("child-chat"))
    expect(child.createdByAgentId).toBe(bot.sessionId)
    expect(child.createdByAgentMachineId).toBe(child.serverId)
  })

  it("says which workspace is gone when a bot is deleted, for the sandbox that was its machine", async () => {
    const running = await setUp()
    const workspaceDeleted = vi.fn(async () => undefined)
    Object.assign(running.services, { sandboxes: { workspaceDeleted } })
    const bot = decodeBot((await createBot(running, { projectIds: [] })).body)

    await jsonRequest(running.server, `/v1/bots/${bot.id}`, { method: "DELETE" })

    expect(workspaceDeleted.mock.calls).toEqual([[bot.workspaceId]])
  })

  it("takes new panes in a bot's own workspace and in its sub-agents' workspaces", async () => {
    const running = await setUp()
    await running.addProject("api-project", "api")
    const bot = decodeBot((await createBot(running, { projectIds: ["api-project"] })).body)
    const panesIn = async (workspaceId: string) =>
      decode(Schema.Array(WorkspacePane))(
        (await jsonRequest(running.server, "/v1/workspace-panes")).body
      ).filter((pane) => pane.workspaceId === workspaceId)
    const putPane = (workspaceId: string, paneId: string, body: Record<string, unknown>) =>
      jsonRequest(running.server, `/v1/workspaces/${workspaceId}/panes/${paneId}`, {
        body: JSON.stringify(body),
        method: "PUT"
      })
    const terminal = { providerId: "codevisor", paneType: "terminal", title: "Terminal" }
    const [chatPane] = await panesIn(bot.workspaceId)
    if (chatPane === undefined) throw new Error("missing the bot's chat pane")

    const terminalId = randomUUID()

    expect((await putPane(bot.workspaceId, terminalId, terminal)).status).toBe(200)
    expect((await panesIn(bot.workspaceId)).map((pane) => pane.id)).toEqual([
      chatPane.id,
      terminalId
    ])
    expect(
      (
        await putPane(bot.workspaceId, chatPane.id, {
          providerId: chatPane.providerId,
          paneType: chatPane.paneType,
          resourceKind: "session",
          resourceId: bot.sessionId,
          title: "Renamed"
        })
      ).status
    ).toBe(200)

    await jsonRequest(running.server, "/v1/sessions", {
      body: JSON.stringify({
        id: "child-chat",
        projectId: "api-project",
        harnessId: "codex",
        createdByAgentId: bot.sessionId,
        workspaceId: "child-ws"
      }),
      method: "POST"
    })

    expect((await putPane("child-ws", randomUUID(), terminal)).status).toBe(200)
    expect(await panesIn("child-ws")).toHaveLength(2)
  })
})
