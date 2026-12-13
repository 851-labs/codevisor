import { describe, expect, it } from "vitest"

import { checkoutFromRow, parseLabels, serializeLabels, workspaceFromRow } from "./mappers.js"
import type { CheckoutRow, WorkspaceRow } from "./navigation-rows.js"

const workspace: WorkspaceRow = {
  sidebar_position: "fe00000000001",
  sidebar_order_revision: 1,
  id: "workspace-1",
  server_id: "machine-a",
  project_id: "project-1",
  name: "Main",
  has_custom_name: 0,
  is_archived: 1,
  archived_at: "2026-06-01T00:00:00.000Z",
  created_at: "2026-06-01T00:00:00.000Z",
  updated_at: "2026-06-02T00:00:00.000Z",
  labels: '{"team":"core","count":3}',
  main_session_id: null,
  default_checkout_id: "checkout-1",
  checkout_path: "/code/app",
  checkout_git_branch: "main",
  checkout_git_detached_head: "abc123",
  checkout_git_pull_request: "{not json",
  checkout_git_known: 1
}

const checkout: CheckoutRow = {
  id: "checkout-1",
  server_id: "machine-a",
  project_id: "project-1",
  worktree_id: "worktree-1",
  worktree_name: "crispy",
  path: "/code/app",
  git_branch: null,
  git_detached_head: null,
  git_pull_request: JSON.stringify({
    number: 7,
    title: "Ship it",
    state: "open",
    isDraft: false,
    url: "https://example.com/pull/7",
    checks: "passing"
  }),
  git_known: 1,
  created_at: "2026-06-01T00:00:00.000Z",
  updated_at: "2026-06-02T00:00:00.000Z",
  retired_at: "2026-06-03T00:00:00.000Z"
}

describe("navigation mappers", () => {
  it("reads labels, keeping only text values", () => {
    expect(parseLabels('{"team":"core","count":3}')).toEqual({ team: "core" })
    expect(parseLabels('{"count":3}')).toBeUndefined()
    expect(parseLabels("[1]")).toBeUndefined()
    expect(parseLabels("not json")).toBeUndefined()
    expect(parseLabels(null)).toBeUndefined()
    expect(serializeLabels({})).toBeNull()
    expect(serializeLabels({ team: "core" })).toBe('{"team":"core"}')
  })

  it("shows a workspace's archive state, labels and checkout git", () => {
    expect(workspaceFromRow(workspace)).toMatchObject({
      isArchived: true,
      archivedAt: "2026-06-01T00:00:00.000Z",
      updatedAt: "2026-06-02T00:00:00.000Z",
      labels: { team: "core" },
      rootDirectory: "/code/app",
      git: { branch: "main", pullRequest: null, detachedHead: "abc123" }
    })
    expect(workspaceFromRow({ ...workspace, checkout_git_known: 0 }).git).toBeUndefined()
    expect(workspaceFromRow({ ...workspace, default_checkout_id: null }).git).toEqual({
      branch: null,
      pullRequest: null
    })
  })

  it("shows a checkout's worktree, pull request and retirement", () => {
    expect(checkoutFromRow(checkout)).toMatchObject({
      worktreeId: "worktree-1",
      worktreeName: "crispy",
      git: { branch: null, pullRequest: { number: 7 } },
      updatedAt: "2026-06-02T00:00:00.000Z",
      retiredAt: "2026-06-03T00:00:00.000Z"
    })
  })
})
