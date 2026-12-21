import { productionFoodWorktreeNames } from "@codevisor/worktrees"
import { expect, it } from "vitest"

import { memoryDatabase, navigationDelta, run } from "./test-support.js"

it("gives workspaces sharing a directory distinct handles independent of title and checkout", async () => {
  const { db, project } = await memoryDatabase()
  const request = {
    projectId: project.id,
    name: "Fix login",
    hasCustomName: true,
    rootDirectory: project.locations[0]!.folderPath
  }
  const first = await run(
    db.upsertWorkspace({ ...request, id: "00000000-0000-4000-8000-000012345678" })
  )
  const second = await run(
    db.upsertWorkspace({ ...request, id: "11111111-0000-4000-8000-000012345678" })
  )
  expect(first.handle).toBe("havarti")
  expect(productionFoodWorktreeNames).toContain(second.handle)
  expect(second.handle).not.toBe(first.handle)
  const snapshot = await run(db.getWorkspaceSnapshot)
  expect(snapshot.checkouts.map((checkout) => checkout.worktreeName)).toEqual([undefined])

  const renamed = await run(db.upsertWorkspace({ ...request, id: first.id, name: "Auth" }))
  expect(renamed.handle).toBe(first.handle)
  const archived = await run(db.updateWorkspace(first.id, { isArchived: true }))
  expect(archived.handle).toBe(first.handle)
})

it("keeps a worktree handle when the main chat acquires a title and syncs it", async () => {
  const { db, project } = await memoryDatabase()
  const before = await run(db.latestEventCursor)
  const { workspace, session } = await run(
    db.createWorkspaceWithSession({
      workspace: { projectId: project.id, name: "popcorn", hasCustomName: false },
      session: { projectId: project.id, harnessId: "codex", worktreeName: "popcorn" }
    })
  )
  expect(workspace.handle).toBe("popcorn")
  await run(db.updateSessionTitleFromHarness(session.id, "Fix login"))
  const batch = await run(db.readSyncBatch(before))
  expect(navigationDelta(batch.events[0]).workspaces).toMatchObject([
    { id: workspace.id, name: "Fix login", handle: "popcorn" }
  ])
})

it("takes the existing chat's worktree name when wrapping it in a workspace", async () => {
  const { db, project } = await memoryDatabase()
  const session = { projectId: project.id, harnessId: "codex" }
  const chat = await run(db.createSession({ ...session, worktreeName: "peach" }))
  const { workspace } = await run(
    db.createWorkspaceWithSession({
      workspace: {
        id: "00000000-0000-4000-8000-000012345678",
        projectId: project.id,
        name: "Fix sidebar",
        hasCustomName: true
      },
      session: { ...session, id: chat.id }
    })
  )
  expect(workspace.handle).toBe("peach")
})

it("resolves a handle collision when a workspace moves between projects", async () => {
  const { db, project } = await memoryDatabase()
  const other = await run(db.createProject({ folderPath: "/tmp/second-project" }))
  const request = { name: "Fix login", hasCustomName: true }
  const id = "00000000-0000-4000-8000-000012345678"
  const first = await run(db.upsertWorkspace({ ...request, id, projectId: project.id }))
  const second = await run(
    db.upsertWorkspace({
      ...request,
      id: "11111111-0000-4000-8000-000012345678",
      projectId: other.id
    })
  )
  expect(first.handle).toBe(second.handle)
  const moved = await run(db.upsertWorkspace({ ...request, id, projectId: other.id }))
  expect(productionFoodWorktreeNames).toContain(moved.handle)
  expect(moved.handle).not.toBe(second.handle)
})

it("backfills live and archived workspaces, preserving worktree names and custom titles", async () => {
  const { db, sqlite, project } = await memoryDatabase()
  const request = { projectId: project.id, name: "Fix sidebar", hasCustomName: true }
  const first = await run(db.upsertWorkspace(request))
  const second = await run(db.upsertWorkspace({ ...request, isArchived: true }))
  const { workspace } = await run(
    db.createWorkspaceWithSession({
      workspace: request,
      session: { projectId: project.id, harnessId: "codex", worktreeName: "popcorn" }
    })
  )
  sqlite.exec(`
    drop index workspace_handles;
    alter table workspaces drop column handle;
    delete from schema_migrations where id = 122;
  `)
  const before = await run(db.latestEventCursor)
  await run(db.migrate)
  const snapshot = await run(db.getNavigationSnapshot)
  const handles = new Map(snapshot.workspaces.map((row) => [row.id, row.handle]))
  expect(handles.get(workspace.id)).toBe("popcorn")
  expect(productionFoodWorktreeNames).toContain(handles.get(first.id))
  expect(productionFoodWorktreeNames).toContain(handles.get(second.id))
  expect(new Set(handles.values()).size).toBe(3)
  expect(snapshot.workspaces.every((row) => row.name === "Fix sidebar")).toBe(true)
  const batch = await run(db.readSyncBatch(before))
  expect(navigationDelta(batch.events[0]).workspaces).toHaveLength(3)
  await run(db.migrate)
  expect(await run(db.listWorkspaces)).toEqual(snapshot.workspaces)
})
