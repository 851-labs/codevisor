import { tmpdir } from "node:os"
import { join } from "node:path"

import type { Sandbox } from "@codevisor/api"
import { describe, expect, it } from "vitest"

import type { ArchivedWorkspace } from "./sandbox-archived-workspace.js"
import { restoreFromCloud, type CloudRestoreDeps } from "./sandbox-cloud-restore.js"
import { makeSavedChatsStore } from "./sandbox-saved-chats-store.js"

const work = { head: "abc", snapshot: "def", bundle: "Zm9v" }

const archived: Sandbox = {
  id: "old-sandbox",
  provider: "daytona",
  name: "Spike box",
  projectId: "project-1",
  repoUrl: "https://github.com/851/codevisor",
  profileId: "profile-1",
  state: "archived",
  createdAt: "2026-12-01T00:00:00.000Z",
  workspaceId: "workspace-1",
  workspaceName: "Fix README",
  hasSavedWork: true
}

const ready: Sandbox = {
  ...archived,
  id: "new-sandbox",
  state: "ready",
  machineId: "server-new",
  remoteProjectId: "remote-project",
  restoresWorkspace: true
}

const restoring = (afterCreate: Sandbox, cloningPolls = 0) => {
  const cloudCalls: string[] = []
  const toolCalls: Array<{ tool: string; args: unknown }> = []
  const kept: ArchivedWorkspace[] = []
  const removed: string[] = []
  let created: unknown
  const deps: CloudRestoreDeps = {
    cloud: {
      request: async (method, path, body) => {
        cloudCalls.push(`${method} ${path}`)
        if (path === "/api/sandboxes/old-sandbox" && method === "GET") return archived
        if (path === "/api/sandboxes" && method === "POST") {
          created = body
          return { ...afterCreate, state: "creating" }
        }
        if (path.endsWith("/wait")) {
          if (cloningPolls > 0) {
            cloningPolls -= 1
            return { ...afterCreate, state: "cloning", timedOut: true }
          }
          return { ...afterCreate, timedOut: false }
        }
        return undefined
      }
    },
    savedWork: {
      get: async () => work,
      remove: async (workspaceId) => {
        removed.push(`work ${workspaceId}`)
      }
    },
    savedChats: {
      ...makeSavedChatsStore(join(tmpdir(), "unused-saved-chats")),
      remove: async (workspaceId) => {
        removed.push(`chats ${workspaceId}`)
      }
    },
    localWorkspaces: {
      keepArchived: async (placeholder) => {
        kept.push(placeholder)
        return true
      },
      remove: async (workspaceId) => {
        removed.push(`placeholder ${workspaceId}`)
      }
    },
    remoteTools: {
      call: async (_machineId, tool, args) => {
        toolCalls.push({ tool, args })
        return {}
      }
    },
    clock: { now: () => 0, sleep: async () => {} },
    log: () => {}
  }
  return { deps, cloudCalls, toolCalls, kept, removed, created: () => created }
}

describe("restoring a cloud sandbox's archived workspace from the machine that kept it", () => {
  it("starts a new sandbox on the same branch, puts the work back, and only then forgets the old one", async () => {
    const run = restoring(ready, 60)

    await restoreFromCloud(run.deps, "workspace-1", "old-sandbox", "Identify OS and hostname")

    expect(run.toolCalls[1]?.args).toMatchObject({ name: "Identify OS and hostname" })
    expect(run.created()).toMatchObject({
      profileId: "profile-1",
      workspaceId: "workspace-1",
      restoresWorkspace: true,
      hasSavedWork: true
    })
    expect(run.toolCalls.map((call) => call.tool)).toEqual([
      "fleet.sandbox_chats",
      "codevisor.workspaces.upsert"
    ])
    expect(run.toolCalls[0]?.args).toMatchObject({
      action: "restore_work",
      projectId: "remote-project",
      work
    })
    expect(run.cloudCalls.at(-1)).toBe("DELETE /api/sandboxes/old-sandbox")
    expect(run.removed).toEqual([
      "placeholder workspace-1",
      "work workspace-1",
      "chats workspace-1"
    ])
  })

  it("archives the workspace again and keeps everything when the new sandbox doesn't start", async () => {
    const run = restoring({ ...ready, state: "failed", error: "out of quota" })

    await expect(restoreFromCloud(run.deps, "workspace-1", "old-sandbox")).rejects.toThrow(
      "out of quota"
    )

    expect(run.kept).toEqual([
      {
        workspaceId: "workspace-1",
        name: "Fix README",
        projectId: "project-1",
        sandboxId: "old-sandbox"
      }
    ])
    expect(run.cloudCalls).toContain("DELETE /api/sandboxes/new-sandbox")
    expect(run.cloudCalls).not.toContain("DELETE /api/sandboxes/old-sandbox")
    expect(run.removed).toEqual([])
  })
})
