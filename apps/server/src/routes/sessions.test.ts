import { mkdirSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { decode } from "@codevisor/api"
import { Schema } from "effect"
import { describe, expect, it } from "vitest"

import { jsonRequest, run, start, tempDirs, waitFor, listEvents } from "../test-support.js"
import { endedTurns } from "./bot-test-support.js"
import {
  CreatedSession,
  Identified,
  setUpWorkspace,
  createFirstSession
} from "./session-test-support.js"

describe("sessions routes", () => {
  it("deleting a workspace's last session deletes the workspace too", async () => {
    const { server, services } = await start()
    const folder = mkdtempSync(join(tmpdir(), "codevisor-cascade-project-"))
    tempDirs.push(folder)
    const project = decode(Identified)(
      (
        await jsonRequest(server, "/v1/projects", {
          body: JSON.stringify({ folderPath: folder }),
          method: "POST"
        })
      ).body
    )
    await jsonRequest(server, "/v1/workspaces/cascade-ws", {
      body: JSON.stringify({ projectId: project.id, name: "Cascade", hasCustomName: false }),
      method: "PUT"
    })
    const makeSession = async () =>
      decode(Identified)(
        (
          await jsonRequest(server, "/v1/sessions", {
            body: JSON.stringify({
              projectId: project.id,
              harnessId: "codex",
              workspaceId: "cascade-ws"
            }),
            method: "POST"
          })
        ).body
      )
    const first = await makeSession()
    const second = await makeSession()

    expect(
      (await jsonRequest(server, `/v1/sessions/${first.id}`, { method: "DELETE" })).status
    ).toBe(204)
    expect(await run(services.db.listWorkspaces)).toHaveLength(1)

    expect(
      (await jsonRequest(server, `/v1/sessions/${second.id}`, { method: "DELETE" })).status
    ).toBe(204)
    expect(await run(services.db.listWorkspaces)).toHaveLength(0)
    const events = listEvents(services)
    expect(events.some((event) => event.kind === "workspace.deleted")).toBe(true)

    const detached = decode(Identified)(
      (
        await jsonRequest(server, "/v1/sessions", {
          body: JSON.stringify({ projectId: project.id, harnessId: "codex" }),
          method: "POST"
        })
      ).body
    )
    expect(
      (await jsonRequest(server, `/v1/sessions/${detached.id}`, { method: "DELETE" })).status
    ).toBe(204)
    expect(await run(services.db.listWorkspaces)).toHaveLength(0)
  })

  it("opens a session in one round-trip, creating project and session only when missing", async () => {
    const { agents, server, services } = await start()
    const projectRoot = mkdtempSync(join(tmpdir(), "codevisor-server-open-"))
    tempDirs.push(projectRoot)
    const workspaceFolder = join(projectRoot, "workspace")
    mkdirSync(workspaceFolder)

    const opened = await jsonRequest(server, "/v1/sessions/open-session-1/open", {
      body: JSON.stringify({
        project: { folderPath: workspaceFolder, id: "open-project-1" },
        session: {
          harnessId: "codex",
          id: "open-session-1",
          projectId: "open-project-1",
          title: "Open flow"
        },
        transcriptLimit: 8
      }),
      method: "POST"
    })
    expect(opened.status).toBe(200)
    expect(opened.body).toMatchObject({
      session: { id: "open-session-1", projectId: "open-project-1", title: "Open flow" },
      transcript: { hasMore: false, items: [], pendingPlanApproval: false }
    })
    expect(agents.creations).toEqual([["codex", workspaceFolder]])

    await run(
      services.db.appendEvent("session.output", "open-session-1", {
        sessionUpdate: "plan",
        entries: [{ content: "Implement", priority: "medium", status: "in_progress" }]
      })
    )

    const unchanged = await jsonRequest(server, "/v1/sessions/open-session-1/open", {
      body: JSON.stringify({
        session: { harnessId: "codex", projectId: "open-project-1" }
      }),
      method: "POST"
    })
    expect(unchanged.status).toBe(200)
    expect(unchanged.body).toMatchObject({
      session: { title: "Open flow" },
      transcript: {
        sessionPlan: {
          entries: [{ content: "Implement", priority: "medium", status: "in_progress" }]
        }
      }
    })

    await jsonRequest(server, "/v1/projects/open-project-1", {
      body: JSON.stringify({ name: "Renamed project" }),
      method: "PATCH"
    })
    const reopened = await jsonRequest(server, "/v1/sessions/open-session-1/open", {
      body: JSON.stringify({
        project: { folderPath: workspaceFolder, id: "open-project-1" },
        session: {
          harnessId: "codex",
          id: "open-session-1",
          projectId: "open-project-1",
          title: "Open flow"
        },
        update: { title: "Renamed on open" }
      }),
      method: "POST"
    })
    expect(reopened.status).toBe(200)
    expect(reopened.body).toMatchObject({ session: { title: "Renamed on open" } })
    expect(agents.creations).toHaveLength(1)
    const projects = decode(
      Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String }))
    )((await jsonRequest(server, "/v1/projects")).body)
    expect(projects.find((candidate) => candidate.id === "open-project-1")?.name).toBe(
      "Renamed project"
    )

    expect(
      (
        await jsonRequest(server, "/v1/sessions/other-id/open", {
          body: JSON.stringify({
            session: { harnessId: "codex", id: "open-session-1", projectId: "open-project-1" }
          }),
          method: "POST"
        })
      ).status
    ).toBe(400)

    expect(
      (
        await jsonRequest(server, "/v1/sessions/open-session-1/open", {
          body: JSON.stringify({
            session: { harnessId: "codex", projectId: "open-project-1" },
            transcriptLimit: 0
          }),
          method: "POST"
        })
      ).status
    ).toBe(400)

    expect(
      (
        await jsonRequest(server, "/v1/sessions/orphan-session/open", {
          body: JSON.stringify({
            session: { harnessId: "codex", id: "orphan-session", projectId: "missing-project" }
          }),
          method: "POST"
        })
      ).status
    ).toBe(404)
  })

  it("treats differently-cased session ids as one session instead of minting a case-twin", async () => {
    const { server } = await start()
    const projectRoot = mkdtempSync(join(tmpdir(), "codevisor-server-case-"))
    tempDirs.push(projectRoot)
    const workspaceFolder = join(projectRoot, "workspace")
    mkdirSync(workspaceFolder)

    const lowerId = "ab12cd34-ef56-4789-a012-3456789abcde"
    const upperId = lowerId.toUpperCase()
    const project = decode(Identified)(
      (
        await jsonRequest(server, "/v1/projects", {
          body: JSON.stringify({ folderPath: workspaceFolder, id: "case-project" }),
          method: "POST"
        })
      ).body
    )
    const created = await jsonRequest(server, "/v1/sessions", {
      body: JSON.stringify({
        id: lowerId,
        projectId: project.id,
        harnessId: "codex",
        title: "Created remotely"
      }),
      method: "POST"
    })
    expect(created.status).toBe(201)

    const opened = await jsonRequest(server, `/v1/sessions/${upperId}/open`, {
      body: JSON.stringify({
        session: {
          harnessId: "codex",
          id: upperId,
          projectId: project.id.toUpperCase(),
          title: "Created remotely"
        }
      }),
      method: "POST"
    })
    expect(opened.status).toBe(200)
    expect(opened.body).toMatchObject({ session: { id: lowerId, title: "Created remotely" } })

    const renamed = await jsonRequest(server, `/v1/sessions/${upperId}`, {
      body: JSON.stringify({ title: "Renamed from the Mac" }),
      method: "PATCH"
    })
    expect(renamed.status).toBe(200)
    const sessions = decode(
      Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String }))
    )((await jsonRequest(server, "/v1/sessions")).body)
    const twins = sessions.filter((session) => session.id.toLowerCase() === lowerId)
    expect(twins).toHaveLength(1)
    expect(twins[0]).toMatchObject({ id: lowerId, title: "Renamed from the Mac" })
  })

  it("answers a malformed percent-encoded session id with a JSON failure", async () => {
    const { server } = await start()

    const malformed = await jsonRequest(server, "/v1/sessions/%ZZ")

    expect(malformed).toEqual({ status: 400, body: { error: "URI malformed" } })
  })

  it("creates sessions with harness titles, deferred and concurrent creation, and lookups", async () => {
    const { agents, server, services, workspace, workspaceFolder } = await setUpWorkspace()
    const session = await createFirstSession(server, workspace)
    await agents.emit(session.agentSessionId, {
      kind: "session.updated",
      subjectId: session.agentSessionId,
      payload: { sessionUpdate: "session_info_update", title: "  Harness-generated title  " }
    })
    expect((await jsonRequest(server, `/v1/sessions/${session.id}`)).body).toMatchObject({
      session: { title: "Harness-generated title" }
    })
    await agents.emit(session.agentSessionId, {
      kind: "session.updated",
      subjectId: session.agentSessionId,
      payload: {
        sessionUpdate: "session_info_update",
        title: "Harness-generated title"
      }
    })
    await agents.emit(session.agentSessionId, {
      kind: "session.updated",
      subjectId: session.agentSessionId,
      payload: { sessionUpdate: "session_info_update", title: "   " }
    })
    expect((await jsonRequest(server, `/v1/sessions/${session.id}`)).body).toMatchObject({
      session: { title: "Harness-generated title" }
    })
    await jsonRequest(server, `/v1/sessions/${session.id}`, {
      body: JSON.stringify({ title: "User-provided title" }),
      method: "PATCH"
    })
    await agents.emit(session.agentSessionId, {
      kind: "session.updated",
      subjectId: session.agentSessionId,
      payload: {
        sessionUpdate: "session_info_update",
        title: "Later harness-generated title"
      }
    })
    expect((await jsonRequest(server, `/v1/sessions/${session.id}`)).body).toMatchObject({
      session: { title: "User-provided title" }
    })
    expect(
      (
        await jsonRequest(server, "/v1/sessions", {
          body: JSON.stringify({
            id: session.id,
            projectId: workspace.id,
            harnessId: "codex",
            title: "First chat"
          }),
          method: "POST"
        })
      ).body
    ).toMatchObject({ agentSessionId: "agent-codex-codevisor", id: session.id })

    const deferredResponse = await jsonRequest(server, "/v1/sessions", {
      body: JSON.stringify({
        projectId: workspace.id,
        harnessId: "codex",
        title: "Deferred chat",
        deferAgentSession: true
      }),
      method: "POST"
    })
    const deferred = decode(CreatedSession)(deferredResponse.body)
    expect(deferred.agentSessionId).toBe("")
    expect(agents.creations).toEqual([["codex", workspaceFolder]])
    await jsonRequest(server, `/v1/sessions/${deferred.id}/prompt`, {
      body: JSON.stringify({ text: "hello deferred" }),
      method: "POST"
    })
    await waitFor(() => agents.prompts.some((prompt) => prompt[1] === "hello deferred"))
    await waitFor(() => endedTurns({ services }, deferred.id) > 0)
    const deferredDetail = decode(
      Schema.Struct({ session: Schema.Struct({ agentSessionId: Schema.optional(Schema.String) }) })
    )((await jsonRequest(server, `/v1/sessions/${deferred.id}`)).body)
    expect(deferredDetail.session.agentSessionId).toBe("agent-codex-codevisor")
    expect(agents.prompts).toContainEqual(["agent-codex-codevisor", "hello deferred"])

    const harnessless = await jsonRequest(server, "/v1/sessions", {
      body: JSON.stringify({ projectId: workspace.id, harnessId: "", title: "No harness" }),
      method: "POST"
    })
    expect(harnessless.status).toBe(400)

    const concurrentSessionBody = JSON.stringify({
      id: "client-session-concurrent",
      projectId: workspace.id,
      harnessId: "codex",
      title: "Concurrent chat"
    })
    const workspaceCreationsBeforeConcurrent = agents.creations.filter(
      (creation) => creation[1] === workspaceFolder
    ).length
    const [firstConcurrent, secondConcurrent] = await Promise.all([
      jsonRequest(server, "/v1/sessions", {
        body: concurrentSessionBody,
        method: "POST"
      }),
      jsonRequest(server, "/v1/sessions", {
        body: concurrentSessionBody,
        method: "POST"
      })
    ])
    expect([firstConcurrent.status, secondConcurrent.status].toSorted((a, b) => a - b)).toEqual([
      200, 201
    ])
    expect(firstConcurrent.body).toMatchObject({
      agentSessionId: "agent-codex-codevisor",
      id: "client-session-concurrent"
    })
    expect(secondConcurrent.body).toEqual(firstConcurrent.body)
    expect(agents.creations.filter((creation) => creation[1] === workspaceFolder)).toHaveLength(
      workspaceCreationsBeforeConcurrent + 1
    )

    expect(await jsonRequest(server, "/v1/sessions")).toMatchObject({
      body: expect.arrayContaining([expect.objectContaining({ id: session.id })])
    })
    expect((await jsonRequest(server, `/v1/sessions/${session.id}`)).body).toMatchObject({
      session: { id: session.id }
    })
    expect(await jsonRequest(server, `/v1/sessions/${session.id}/branch-diff`)).toEqual({
      body: null,
      status: 200
    })
    expect((await jsonRequest(server, "/v1/sessions/missing/branch-diff")).status).toBe(404)
    expect(
      (
        await jsonRequest(server, "/v1/sessions", {
          body: JSON.stringify({
            id: "client-session-id",
            projectId: "missing",
            harnessId: "codex"
          }),
          method: "POST"
        })
      ).status
    ).toBe(404)
    const missingWorkspaceResponse = await jsonRequest(server, "/v1/projects", {
      body: JSON.stringify({
        folderPath: "/tmp/codevisor-missing-session-workspace",
        id: "missing-folder-workspace"
      }),
      method: "POST"
    })
    expect(missingWorkspaceResponse.status).toBe(201)
    expect(
      await jsonRequest(server, "/v1/sessions", {
        body: JSON.stringify({
          projectId: "missing-folder-workspace",
          harnessId: "codex"
        }),
        method: "POST"
      })
    ).toEqual({
      body: { error: "Project folder does not exist: /tmp/codevisor-missing-session-workspace" },
      status: 400
    })
    expect((await jsonRequest(server, "/v1/sessions/missing")).status).toBe(404)
  })
})
