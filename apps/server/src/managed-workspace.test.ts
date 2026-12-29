import type { NavigationSnapshot, Project, SessionSummary, Workspace } from "@codevisor/api"
import { Effect } from "effect"
import { describe, expect, it, onTestFinished, vi } from "vitest"

import { managedNavigation, syncManagedWorkspace } from "./managed-workspace.js"
import { memoryDatabase } from "./routes/session-test-support.js"

const run = Effect.runPromise
const createdAt = "2026-01-01T00:00:00.000Z"
const updatedAt = "2026-01-02T00:00:00.000Z"
const folderPath = "/repo"
const serverId = "server"
const projectId = "7a5dff8c-3bf0-45f6-8ada-bbe87708c5cf"
const workspaceId = "9651f972-80a8-4241-a51a-d51ceada3f6b"
const project: Project = {
  id: projectId,
  name: "Repo",
  repoUrl: "https://example.com/team/repo.git",
  origin: "codevisor",
  createdAt,
  locations: [{ id: projectId, projectId, serverId, folderPath, isGitRepository: true, createdAt }]
}
const main: SessionSummary = {
  id: "268F30EB-E424-40C0-A356-279ACFB0A25D",
  projectId,
  serverId,
  workspaceId,
  harnessId: "codex",
  title: "New Chat",
  origin: "codevisor",
  createdAt
}
const child: SessionSummary = {
  ...main,
  id: "6396460F-AAF4-4082-93ED-55C70CAD2C9F",
  title: "Inspect the build",
  harnessId: "claude-code",
  harnessAccountId: "shared-cloud-account",
  createdBy: "agent",
  createdByAgentId: main.id,
  createdByAgentMachineId: serverId,
  configSelections: { model: "sonnet" },
  labels: { task: "review" }
}
const mainId = main.id.toLowerCase()
const childId = child.id.toLowerCase()
const workspace: Workspace = {
  id: workspaceId,
  projectId,
  serverId,
  name: "First pass",
  handle: "sandwich",
  hasCustomName: false,
  isArchived: false,
  rootDirectory: folderPath,
  createdAt,
  mainSessionId: main.id
}

const navigation = (...sessions: SessionSummary[]): NavigationSnapshot => ({
  eventCursor: 0,
  projects: [project],
  workspaces: sessions.length ? [workspace] : [],
  checkouts: [],
  sessions,
  panes: sessions
    .filter((chat) => !chat.isArchived)
    .map((chat) => ({
      id: chat.id,
      workspaceId,
      providerId: "codevisor",
      paneType: "chat",
      title: chat.title,
      resourceKind: "session",
      resourceId: chat.id,
      revision: 1,
      createdAt: chat.createdAt
    }))
})

describe("managed workspace projection", () => {
  it("links recovered chats to the assigned checkout and replays the normal navigation delta", async () => {
    const db = await memoryDatabase()
    await syncManagedWorkspace(db, navigation())
    const empty = await run(db.getNavigationSnapshot)
    expect(empty.projects).toMatchObject([
      {
        id: projectId,
        repoUrl: project.repoUrl,
        locations: [{ serverId, folderPath, isGitRepository: true }]
      }
    ])
    expect(empty.workspaces).toEqual([])

    await syncManagedWorkspace(db, navigation(child, { ...main, agentSessionId: main.id }))
    const snapshot = await run(db.getWorkspaceSnapshot)
    expect(snapshot.checkouts).toMatchObject([{ projectId, path: folderPath }])
    const checkoutId = snapshot.checkouts[0]!.id
    expect(snapshot.workspaces).toMatchObject([
      {
        id: workspaceId,
        name: "First pass",
        mainSessionId: mainId,
        defaultCheckoutId: checkoutId,
        rootDirectory: folderPath
      }
    ])
    expect(snapshot.panes).toMatchObject([
      { id: childId, workspaceId, resourceId: childId, checkoutId },
      { id: mainId, workspaceId, resourceId: mainId, checkoutId }
    ])
    expect(await run(db.getSessionSummary(childId))).toMatchObject({
      projectId,
      workspaceId,
      checkoutId,
      createdByAgentId: mainId,
      harnessId: "claude-code",
      configSelections: child.configSelections,
      labels: child.labels
    })
    expect(await run(db.getSessionSummary(mainId))).toMatchObject({ agentSessionId: main.id })
    expect(await run(db.readSyncBatch(empty.eventCursor))).toMatchObject({
      requiresSnapshot: false,
      events: [
        {
          kind: "navigation.changed",
          payload: {
            sessions: expect.arrayContaining([
              expect.objectContaining({ id: mainId }),
              expect.objectContaining({ id: childId })
            ]),
            workspaces: [{ mainSessionId: mainId }],
            panes: [{ resourceId: childId }, { resourceId: mainId }]
          }
        }
      ]
    })
    expect(await run(db.readSyncBatch(0, mainId))).toMatchObject({ events: [], cursor: 0 })
    expect(await run(db.listChatItemIds(mainId))).toEqual([])
  })

  it("keeps local git state, names, pane edits and closed tabs when Cloud refreshes", async () => {
    const db = await memoryDatabase()
    const id = workspaceId.toUpperCase()
    const source = {
      ...navigation({ ...main, workspaceId: id }, child),
      workspaces: [{ ...workspace, id }]
    }
    await syncManagedWorkspace(db, source)
    await run(db.setWorkspaceGit(workspaceId, { branch: "feature" }, null))
    await run(
      db.updateWorkspace(workspaceId, {
        name: "My workspace",
        hasCustomName: true,
        labels: { owner: "me" }
      })
    )
    const terminal = await run(
      db.upsertWorkspacePane(workspaceId, {
        providerId: "codevisor",
        paneType: "terminal",
        title: "Shell"
      })
    )
    await run(
      db.updateWorkspacePane(workspaceId, mainId, { title: "Pinned", metadata: '{"pinned":true}' })
    )
    await run(db.reorderWorkspacePanes(workspaceId, [terminal.id, mainId, childId]))
    await run(db.deleteWorkspacePane(workspaceId, childId))
    const other = await run(
      db.upsertWorkspace({
        projectId,
        name: "Local",
        hasCustomName: false,
        rootDirectory: "/another-checkout"
      })
    )
    await run(
      db.upsertWorkspacePane(other.id, {
        providerId: "codevisor",
        paneType: "browser",
        title: "Another workspace"
      })
    )
    const before = await run(db.getNavigationSnapshot)

    const chat = { ...main, workspaceId: id, sidebarState: "inProgress" as const, unreadCount: 3 }
    const merged = await managedNavigation(db, { ...source, sessions: [chat, child] })
    expect(merged.checkouts).toMatchObject([{ path: folderPath, git: { branch: "feature" } }])
    const checkoutId = merged.checkouts[0]!.id
    expect(merged.workspaces).toMatchObject([
      {
        id,
        name: "My workspace",
        mainSessionId: main.id,
        rootDirectory: folderPath,
        defaultCheckoutId: checkoutId,
        labels: { owner: "me" },
        git: { branch: "feature" }
      }
    ])
    expect(merged.panes).toMatchObject([
      { id: terminal.id, workspaceId: id, paneType: "terminal", checkoutId },
      {
        id: main.id,
        workspaceId: id,
        resourceId: main.id,
        title: "Pinned",
        metadata: '{"pinned":true}',
        checkoutId
      }
    ])
    expect(merged.sessions).toMatchObject([{ ...chat, checkoutId }, child])
    expect(await managedNavigation(db, navigation())).toMatchObject({
      workspaces: [],
      panes: [],
      sessions: [],
      checkouts: []
    })
    expect(await run(db.getNavigationSnapshot)).toEqual(before)
  })

  it("does not route a Cloud agent's private worktree to the workspace checkout", async () => {
    const db = await memoryDatabase()
    const agent = {
      ...child,
      cwd: folderPath + "-worktrees/" + child.id,
      worktreeName: "codevisor/agent-" + child.id
    }
    const merged = await managedNavigation(db, navigation(main, agent))

    expect(merged.checkouts).toMatchObject([{ path: folderPath }])
    expect(merged.sessions[1]).toMatchObject(agent)
    expect(merged.sessions[1]?.checkoutId).toBeUndefined()
    expect(merged.panes.map((pane) => pane.checkoutId)).toEqual([
      merged.checkouts[0]!.id,
      undefined
    ])
  })

  it("applies Cloud metadata changes only while the local fields still follow Cloud", async () => {
    const db = await memoryDatabase()
    await syncManagedWorkspace(db, navigation(main, child))
    await run(db.updateSession(childId, { labels: { task: "local" } }))
    const changed = {
      ...child,
      configSelections: { model: "opus" },
      labels: { task: "remote" },
      updatedAt
    }
    const merged = await managedNavigation(db, navigation(main, changed))

    expect(merged.sessions[1]).toMatchObject(changed)
    expect(await run(db.getSessionSummary(childId))).toMatchObject({
      configSelections: { model: "opus" },
      labels: { task: "local" },
      updatedAt
    })
  })

  it("follows Cloud renames and archive changes without replacing the chat or its local content", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(createdAt) })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const db = await memoryDatabase()
    await syncManagedWorkspace(db, navigation(main, child))
    await run(db.appendConversationItem(mainId, "user", "saved", "Local text", false))
    const cursor = await run(db.latestEventCursor)
    const renamed = { ...main, updatedAt, title: "Check tests", agentSessionId: main.id }
    const source = {
      ...navigation(renamed, { ...child, isArchived: true }),
      workspaces: [{ ...workspace, name: renamed.title, hasCustomName: true, updatedAt }]
    }
    await syncManagedWorkspace(db, source)

    expect(await run(db.readSyncBatch(cursor))).toMatchObject({
      events: [
        {
          kind: "navigation.changed",
          payload: {
            workspaces: [{ name: "Check tests", hasCustomName: true }],
            panes: [{ id: mainId, title: "Check tests" }],
            deleted: [{ table: "workspace_panes", id: childId }]
          }
        }
      ]
    })
    expect(await run(db.getSessionSummary(childId))).toMatchObject({ isArchived: true })
    expect(await run(db.getSessionSummary(mainId))).toMatchObject({
      title: "Check tests",
      updatedAt
    })
    expect(await run(db.getTranscriptPage(mainId, undefined, 10))).toMatchObject({
      items: [{ messageId: "saved", text: "Local text" }]
    })
    const after = await run(db.latestEventCursor)
    await syncManagedWorkspace(db, source)
    expect(await run(db.latestEventCursor)).toBe(after)
  })

  it("rolls back an entire refresh if an incoming chat belongs to a different project", async () => {
    const db = await memoryDatabase()
    const before = await run(db.getNavigationSnapshot)
    const source = navigation(main, { ...child, projectId: "other" })
    await expect(syncManagedWorkspace(db, source)).rejects.toThrow(/another project/)
    expect(await run(db.getNavigationSnapshot)).toEqual(before)
  })

  it("rejects an unrelated project after the server has established its assignment", async () => {
    const db = await memoryDatabase()
    await syncManagedWorkspace(db, navigation())
    const before = await run(db.getNavigationSnapshot)
    const other = {
      ...project,
      id: "another",
      locations: [{ ...project.locations[0]!, projectId: "another", folderPath: "/another" }]
    }
    await expect(syncManagedWorkspace(db, { ...navigation(), projects: [other] })).rejects.toThrow(
      /assigned to another project/
    )
    expect(await run(db.getNavigationSnapshot)).toEqual(before)
  })

  it.each(["folder", "checkout", "workspace", "chat", "pane", "session pane"])(
    "refuses to take another project's %s",
    async (collision) => {
      const db = await memoryDatabase()
      const other = await run(
        db.createProject({
          folderPath: collision === "folder" ? folderPath : "/other"
        })
      )
      const otherWorkspace = await run(
        db.upsertWorkspace({
          id: collision === "workspace" ? workspaceId : "elsewhere",
          projectId: other.id,
          rootDirectory: collision === "checkout" ? folderPath : "/other",
          name: "Other",
          hasCustomName: false
        })
      )
      if (collision === "chat")
        await run(
          db.createSession({
            id: childId,
            projectId: other.id,
            workspaceId: otherWorkspace.id,
            harnessId: child.harnessId
          })
        )
      if (collision === "pane")
        await run(
          db.upsertWorkspacePane(otherWorkspace.id, {
            id: childId,
            providerId: "codevisor",
            paneType: "terminal",
            title: "Keep me"
          })
        )
      if (collision === "session pane")
        await run(
          db.upsertWorkspacePane(otherWorkspace.id, {
            providerId: "codevisor",
            paneType: "chat",
            title: "Keep linked pane",
            resourceKind: "session",
            resourceId: childId
          })
        )
      const before = await run(db.getNavigationSnapshot)
      await expect(syncManagedWorkspace(db, navigation(main, child))).rejects.toThrow(
        /another project|already in use|another workspace/
      )
      expect(await run(db.getNavigationSnapshot)).toEqual(before)
    }
  )
})
