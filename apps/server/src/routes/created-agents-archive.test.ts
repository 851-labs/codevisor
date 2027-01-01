import { existsSync } from "node:fs"

import { decode, DetachedAgent, SessionSummary, Workspace, Worktree } from "@codevisor/api"
import { Schema } from "effect"
import { describe, expect, it, vi } from "vitest"
import { WebSocket } from "ws"

import { archiveJobs } from "../archive-jobs.js"
import { jsonRequest, run } from "../test-support.js"
import { withWorktreeLifecycle } from "../worktree-lifecycle.js"
import { createBot, decodeBot, setUp, type Running } from "./bot-test-support.js"
import { parseFrame } from "./session-test-support.js"

const chatIn = (running: Running, id: string, references: Record<string, string> = {}) =>
  jsonRequest(running.server, "/v1/sessions", {
    body: JSON.stringify({
      id,
      projectId: "api-project",
      harnessId: "codex",
      workspaceId: `ws-${id}`,
      ...(references.createdByAgentId === undefined ? {} : { createdBy: "agent" }),
      ...references
    }),
    method: "POST"
  })

const archivedIds = async (running: Running): Promise<ReadonlyArray<string>> => {
  await archiveJobs(running.services).idle()
  const workspaces = decode(Schema.Array(Workspace))(
    (await jsonRequest(running.server, "/v1/workspaces")).body
  )
  return workspaces.filter((workspace) => workspace.isArchived).map((workspace) => workspace.id)
}

const looseChat = (running: Running, id: string, ownerId: string, worktreeName?: string) =>
  jsonRequest(running.server, "/v1/sessions", {
    body: JSON.stringify({
      id,
      worktreeName,
      projectId: "api-project",
      harnessId: "codex",
      createdBy: "agent",
      createdByAgentId: ownerId
    }),
    method: "POST"
  })

const archivedChats = async (running: Running): Promise<ReadonlyArray<string>> => {
  await archiveJobs(running.services).idle()
  const chats = decode(Schema.Array(SessionSummary))(
    (await jsonRequest(running.server, "/v1/sessions")).body
  )
  return chats
    .filter((chat) => chat.isArchived === true)
    .map((chat) => chat.id)
    .toSorted()
}

const startedFamily = async () => {
  const running = await setUp()
  const folder = await running.addProject("api-project", "api")
  await chatIn(running, "lead")
  await chatIn(running, "child", { createdByAgentId: "lead" })
  await chatIn(running, "grandchild", { createdByAgentId: "child" })
  await chatIn(running, "fork", { forkedFromAgentId: "lead" })
  await chatIn(running, "unrelated")
  return { ...running, folder }
}

describe("archiving an agent's workspace", () => {
  it("archives every agent it started, and theirs, but not forks or other workspaces", async () => {
    const running = await startedFamily()

    const archived = await jsonRequest(running.server, "/v1/workspaces/ws-lead", {
      body: JSON.stringify({ isArchived: true }),
      method: "PATCH"
    })

    expect(archived.status).toBe(200)
    expect([...(await archivedIds(running))].toSorted()).toEqual([
      "ws-child",
      "ws-grandchild",
      "ws-lead"
    ])
  })

  it("archives descendants without waiting for the workspace cleanup queue", async () => {
    const running = await startedFamily()
    await looseChat(running, "loose", "lead")
    await looseChat(running, "loose-child", "loose")
    await chatIn(running, "loose-grandchild", { createdByAgentId: "loose-child" })
    await looseChat(running, "elsewhere", "unrelated")

    const gate = Promise.withResolvers<void>()
    const held = withWorktreeLifecycle(running.services, running.folder, () => gate.promise)
    try {
      const result = await jsonRequest(running.server, "/v1/workspaces/ws-lead", {
        body: JSON.stringify({ isArchived: true }),
        method: "PATCH"
      })
      expect(result.status).toBe(200)
      expect((await run(running.services.db.getSessionSummary("loose-child"))).isArchived).toBe(
        true
      )
    } finally {
      gate.resolve()
      await held
    }

    expect(await archivedChats(running)).toEqual([
      "child",
      "grandchild",
      "lead",
      "loose",
      "loose-child",
      "loose-grandchild"
    ])
  })

  it("delivers an archived child to a live navigation subscriber without a tab change", async () => {
    const running = await setUp()
    await running.addProject("api-project", "api")
    await chatIn(running, "lead")
    await looseChat(running, "helper", "lead")
    const panes = await run(running.services.db.listWorkspacePanes)
    expect(panes.some((pane) => pane.resourceId === "helper")).toBe(false)

    const socket = new WebSocket(
      `${running.server.url.replace("http:", "ws:")}/v1/events/socket?sync=1`
    )
    const frames: ReturnType<typeof parseFrame>[] = []
    socket.on("message", (data: Buffer) => frames.push(parseFrame(data.toString())))
    try {
      await vi.waitFor(() => expect(frames.at(-1)?.kind).toBe("keepalive"))
      frames.length = 0
      const archived = await jsonRequest(running.server, "/v1/agents/helper/archive", {
        body: JSON.stringify({ callerAgentId: "lead" }),
        method: "POST"
      })
      expect(archived.status).toBe(200)
      await vi.waitFor(() =>
        expect(frames).toContainEqual(
          expect.objectContaining({
            kind: "navigation.changed",
            payload: expect.objectContaining({
              sessions: expect.arrayContaining([
                expect.objectContaining({ id: "helper", isArchived: true })
              ])
            })
          })
        )
      )
    } finally {
      socket.terminate()
    }
  })

  it("archives what a chat owns when an agent archives that chat", async () => {
    const running = await startedFamily()
    await looseChat(running, "loose", "lead")
    await looseChat(running, "loose-child", "loose")

    const archived = await jsonRequest(running.server, "/v1/agents/loose/archive", {
      body: JSON.stringify({ callerAgentId: "lead" }),
      method: "POST"
    })

    expect(archived.body).toEqual({ agentId: "loose", archived: true })
    expect(await archivedChats(running)).toEqual(["loose", "loose-child"])
  })

  it("leaves an agent that stands alone, and the agents it started", async () => {
    const running = await startedFamily()
    const detached = await jsonRequest(running.server, "/v1/agents/child/detach", {
      body: JSON.stringify({}),
      method: "POST"
    })

    await jsonRequest(running.server, "/v1/workspaces/ws-lead", {
      body: JSON.stringify({ isArchived: true }),
      method: "PATCH"
    })

    expect(detached.body).toEqual({ agentId: "child", workspaceId: "ws-child", detached: true })
    expect(await archivedIds(running)).toEqual(["ws-lead"])
  })

  it("moves a helper that shares its starter's workspace into one of its own when it is detached", async () => {
    const running = await startedFamily()
    await jsonRequest(running.server, "/v1/sessions", {
      body: JSON.stringify({
        id: "helper",
        projectId: "api-project",
        harnessId: "codex",
        workspaceId: "ws-lead",
        createdBy: "agent",
        createdByAgentId: "lead"
      }),
      method: "POST"
    })

    const detached = await jsonRequest(running.server, "/v1/agents/helper/detach", {
      body: JSON.stringify({}),
      method: "POST"
    })
    const listed = await jsonRequest(running.server, "/v1/agents?createdByAgentId=lead")
    await jsonRequest(running.server, "/v1/workspaces/ws-lead", {
      body: JSON.stringify({ isArchived: true }),
      method: "PATCH"
    })

    const own = decode(DetachedAgent)(detached.body).workspaceId
    expect(own).not.toBe("ws-lead")
    expect(listed.body).toEqual({
      items: expect.arrayContaining([
        expect.objectContaining({ agentId: "helper", workspaceId: own, standalone: true })
      ])
    })
    expect(await archivedIds(running)).not.toContain(own)
  })

  it("gives a detached agent a workspace when it had none", async () => {
    const running = await startedFamily()
    await looseChat(running, "loose", "lead")

    const detached = decode(DetachedAgent)(
      (
        await jsonRequest(running.server, "/v1/agents/loose/detach", {
          body: JSON.stringify({}),
          method: "POST"
        })
      ).body
    )
    await jsonRequest(running.server, "/v1/workspaces/ws-lead", {
      body: JSON.stringify({ isArchived: true }),
      method: "PATCH"
    })

    expect(detached.workspaceId).toBeDefined()
    expect(await archivedChats(running)).not.toContain("loose")
  })

  it("refuses to detach a chat no agent started", async () => {
    const running = await startedFamily()

    const refused = await jsonRequest(running.server, "/v1/agents/lead/detach", {
      body: JSON.stringify({}),
      method: "POST"
    })

    expect(refused).toMatchObject({
      status: 422,
      body: { error: expect.stringContaining("already stands alone") }
    })
  })

  it("does the same when an agent archives the workspace with workspaces.archive", async () => {
    const running = await startedFamily()

    const archived = await jsonRequest(running.server, "/v1/workspaces/ws-child/archive", {
      body: JSON.stringify({}),
      method: "POST"
    })

    expect(archived.status).toBe(200)
    expect([...(await archivedIds(running))].toSorted()).toEqual(["ws-child", "ws-grandchild"])
  })

  it("refuses an agent that tries to archive or detach a bot", async () => {
    const running = await setUp()
    await running.addProject("api-project", "api")
    const bot = decodeBot((await createBot(running, { projectIds: ["api-project"] })).body)
    await jsonRequest(running.server, "/v1/sessions", {
      body: JSON.stringify({
        id: "beside-bot",
        projectId: bot.projectId,
        harnessId: "codex",
        workspaceId: bot.workspaceId,
        createdBy: "agent",
        createdByAgentId: bot.sessionId
      }),
      method: "POST"
    })

    const archived = await jsonRequest(running.server, `/v1/agents/${bot.sessionId}/archive`, {
      body: JSON.stringify({ callerAgentId: "beside-bot" }),
      method: "POST"
    })
    const detached = await jsonRequest(running.server, `/v1/agents/${bot.sessionId}/detach`, {
      body: JSON.stringify({}),
      method: "POST"
    })

    expect([archived.status, detached.status]).toEqual([409, 409])
    expect(JSON.stringify(archived.body)).toContain("is a bot")
    expect(await archivedChats(running)).toEqual([])
  })

  it("confirms the bot archive and retries a failed child snapshot without skipping descendants", async () => {
    const running = await setUp()
    await running.addProject("api-project", "api")
    const bot = decodeBot((await createBot(running, { projectIds: ["api-project"] })).body)
    const tree = decode(Worktree)(
      (
        await jsonRequest(running.server, "/v1/projects/api-project/worktrees", {
          body: JSON.stringify({ name: "sushi" }),
          method: "POST"
        })
      ).body
    )
    await looseChat(running, "helper", bot.sessionId, tree.name)
    await chatIn(running, "bot-task", { createdByAgentId: "helper" })
    vi.spyOn(running.services.checkouts, "snapshotWorktree").mockRejectedValueOnce(
      new Error("snapshot unavailable")
    )

    const result = await jsonRequest(running.server, `/v1/bots/${bot.id}`, {
      body: JSON.stringify({ isArchived: true }),
      method: "PATCH"
    })

    expect(result.status).toBe(200)
    expect(decodeBot(result.body).isArchived).toBe(true)
    expect(await archivedIds(running)).toEqual(["ws-bot-task"])
    expect(existsSync(tree.path)).toBe(false)
    expect(await run(running.services.db.listArchivedWorktrees("api-project"))).toMatchObject([
      { id: tree.id, state: "complete" }
    ])
  })
})
