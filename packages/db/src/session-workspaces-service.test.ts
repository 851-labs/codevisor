import { Effect } from "effect"
import { describe, expect, it } from "vitest"

import { DatabaseError, makeDatabase } from "./index.js"
import { run, tempDatabase } from "./test-support.js"

describe("session workspaces service", () => {
  it("moves a session's pane with its membership and deletes it on detach", async () => {
    const db = await run(makeDatabase({ filename: tempDatabase(), serverId: "local" }))
    try {
      const project = await run(db.createProject({ folderPath: "/tmp/detached-session-pane" }))
      const workspace = await run(
        db.upsertWorkspace({ projectId: project.id, name: "Main", hasCustomName: false })
      )
      const first = await run(db.createSession({ projectId: project.id, harnessId: "codex" }))
      const second = await run(db.createSession({ projectId: project.id, harnessId: "codex" }))
      await run(db.setSessionWorkspace(first.id, workspace.id))
      await run(db.setSessionWorkspace(second.id, workspace.id))

      await run(db.setSessionWorkspace(first.id, null))

      expect(await run(db.listWorkspacePanes)).toEqual([
        expect.objectContaining({ resourceId: second.id })
      ])
      const target = await run(
        db.upsertWorkspace({ projectId: project.id, name: "Target", hasCustomName: false })
      )
      await run(db.setSessionWorkspace(second.id, target.id))
      await run(db.setSessionWorkspace(second.id, target.id))
      const third = await run(db.createSession({ projectId: project.id, harnessId: "codex" }))
      await run(db.setSessionWorkspace(third.id, workspace.id))
      await run(db.setSessionWorkspace(third.id, target.id))
      const panes = await run(db.listWorkspacePanes)
      expect(panes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ workspaceId: target.id, resourceId: second.id }),
          expect.objectContaining({ workspaceId: target.id, resourceId: third.id })
        ])
      )
      expect(panes.filter((pane) => pane.workspaceId === workspace.id)).toEqual([])
    } finally {
      await run(db.close)
    }
  })

  it("archives a workspace at the time it was archived elsewhere, and keeps that time when restated", async () => {
    const db = await Effect.runPromise(
      makeDatabase({ filename: tempDatabase(), serverId: "local" })
    )
    try {
      const project = await run(db.createProject({ folderPath: "/tmp/archived-elsewhere" }))
      const archivedAt = "2026-12-02T10:00:00.000Z"
      const kept = await run(
        db.upsertWorkspace({
          id: "c0ffee00-0000-4000-8000-0000000000aa",
          projectId: project.id,
          name: "Fix README",
          hasCustomName: true,
          isArchived: true,
          archivedAt
        })
      )
      expect(kept).toMatchObject({ isArchived: true, archivedAt })

      const restated = await run(
        db.upsertWorkspace({
          id: kept.id,
          projectId: project.id,
          name: "Fix README",
          hasCustomName: true,
          isArchived: true,
          archivedAt: "2026-12-03T10:00:00.000Z"
        })
      )
      expect(restated.archivedAt).toBe(archivedAt)
    } finally {
      await Effect.runPromise(db.close)
    }
  })

  it("keeps a chat's tab slot when its current workspace is restated", async () => {
    const db = await run(makeDatabase({ filename: tempDatabase(), serverId: "local" }))
    try {
      const project = await run(db.createProject({ folderPath: "/tmp/restated-session-pane" }))
      const workspace = await run(
        db.upsertWorkspace({ projectId: project.id, name: "Main", hasCustomName: false })
      )
      const first = await run(db.createSession({ projectId: project.id, harnessId: "codex" }))
      const second = await run(db.createSession({ projectId: project.id, harnessId: "codex" }))
      await run(db.setSessionWorkspace(first.id, workspace.id))
      await run(db.setSessionWorkspace(second.id, workspace.id))
      const before = await run(db.listWorkspacePanes)

      await run(db.setSessionWorkspace(first.id, workspace.id))

      expect(await run(db.listWorkspacePanes)).toEqual(before)
    } finally {
      await run(db.close)
    }
  })

  it("binds sessions to pane workspaces at creation and afterwards", async () => {
    const db = await run(makeDatabase({ filename: tempDatabase(), serverId: "local" }))
    try {
      const project = await run(db.createProject({ folderPath: "/tmp/workspace-sessions" }))
      const workspace = await run(
        db.upsertWorkspace({
          id: "workspace-1",
          projectId: project.id,
          name: "Main",
          hasCustomName: false
        })
      )

      const attached = await run(
        db.createSession({ projectId: project.id, harnessId: "codex", workspaceId: workspace.id })
      )
      expect(attached.workspaceId).toBe(workspace.id)
      expect(
        (await run(db.listSessions)).find((session) => session.id === attached.id)?.workspaceId
      ).toBe(workspace.id)

      const detached = await run(db.createSession({ projectId: project.id, harnessId: "codex" }))
      expect(detached.workspaceId).toBeUndefined()

      await run(db.setSessionWorkspace(detached.id, workspace.id))
      expect((await run(db.getSessionSummary(detached.id))).workspaceId).toBe(workspace.id)
      await run(db.setSessionWorkspace(detached.id, null))
      expect((await run(db.getSessionSummary(detached.id))).workspaceId).toBeUndefined()
      expect(await run(db.listWorkspacePanes)).toEqual([])
      await run(db.setSessionWorkspace(attached.id, null))
      expect(await run(db.listWorkspacePanes)).toEqual([])

      const deletionWorkspace = await run(
        db.upsertWorkspace({ projectId: project.id, name: "Delete", hasCustomName: false })
      )
      const deletedSession = await run(
        db.createSession({ projectId: project.id, harnessId: "codex" })
      )
      await run(db.setSessionWorkspace(deletedSession.id, deletionWorkspace.id))
      await run(db.deleteSession(deletedSession.id))
      expect(
        (await run(db.listWorkspacePanes)).find((pane) => pane.workspaceId === deletionWorkspace.id)
      ).toBeUndefined()

      await expect(run(db.setSessionWorkspace("missing", workspace.id))).rejects.toBeInstanceOf(
        DatabaseError
      )
      await expect(
        run(db.setSessionWorkspace(detached.id, "missing-workspace"))
      ).rejects.toBeInstanceOf(DatabaseError)
    } finally {
      await Effect.runPromise(db.close)
    }
  })
})
