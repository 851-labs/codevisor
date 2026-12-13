import { Effect } from "effect"
import { describe, expect, it } from "vitest"

import {
  conformanceProjects,
  emptyMemoryNavigation,
  memoryNavigationRows,
  runNavigationConformance,
  type ConformanceLog,
  type MemoryNavigation
} from "./index.js"

const run = (): { readonly log: ConformanceLog; readonly state: MemoryNavigation } => {
  const state = emptyMemoryNavigation()
  const log = runNavigationConformance({
    rows: memoryNavigationRows(state),
    insertSession: (row) =>
      Effect.sync(() => {
        state.sessions.set(row.id, row)
      }),
    deleteSession: (id) =>
      Effect.sync(() => {
        state.sessions.delete(id)
      })
  })
  return { log, state }
}

const outcome = (log: ConformanceLog, step: string) =>
  log.steps.find((candidate) => candidate.step === step)?.outcome

const workspaceNamed = (state: MemoryNavigation, name: string) =>
  [...state.workspaces.values()].find((workspace) => workspace.name === name)

describe("navigation rules", () => {
  it("refuses bad requests with the status the apps expect", () => {
    const { log } = run()
    expect(outcome(log, "pane id that is not a uuid")).toEqual({
      refused: 400,
      message: "Pane id must be a UUID: pane-1"
    })
    expect(outcome(log, "pane body names another id")).toMatchObject({ refused: 400 })
    expect(outcome(log, "pane in a missing workspace")).toMatchObject({ refused: 404 })
    expect(outcome(log, "rename a missing pane")).toMatchObject({ refused: 404 })
    expect(outcome(log, "reorder a missing workspace")).toMatchObject({ refused: 404 })
    expect(outcome(log, "promotion to another project")).toEqual({
      refused: 409,
      message: "Chat and workspace must belong to the same project"
    })
    expect(outcome(log, "body names another workspace")).toMatchObject({ refused: 400 })
    expect(outcome(log, "ensure home from another project")).toMatchObject({ refused: 409 })
    expect(outcome(log, "place a chat in a missing workspace")).toEqual({
      failed: "FOREIGN KEY constraint failed"
    })
    expect(outcome(log, "place a chat in another project's workspace")).toMatchObject({
      failed: expect.stringContaining("belong to different projects")
    })
  })

  it("names a workspace after its main chat until someone picks a name", () => {
    const { log, state } = run()
    const named = outcome(log, "main chat gets a title")
    expect(named).toEqual({ value: null })
    const renamed = workspaceNamed(state, "macro")
    expect(renamed?.has_custom_name).toBe(1)
    expect(outcome(log, "harness retitles the main chat")).toEqual({ value: false })
    expect(state.sessions.get(renamed!.main_session_id!)?.title).toBe("macro")
  })

  it("orders the sidebar by position and counts order changes", () => {
    const { log } = run()
    expect(outcome(log, "move side to the top")).toMatchObject({
      value: { value: { workspace: { sidebarOrderRevision: 2 } } }
    })
  })

  it("publishes an event for every change and none for a no-op", () => {
    const { log } = run()
    expect(outcome(log, "close in a missing workspace")).toEqual({ value: { events: [] } })
    expect(outcome(log, "delete a missing workspace")).toEqual({ value: { events: [] } })
    expect(outcome(log, "delete side")).toMatchObject({
      value: { events: [{ kind: "workspace.deleted" }] }
    })
  })

  it("keeps a chat in one pane, detaches chats from deleted workspaces, and adopts checkouts", () => {
    const { state } = run()
    const sessionPanes = [...state.panes.values()].filter(
      (pane) => pane.resource_kind === "session"
    )
    const resources = sessionPanes.map((pane) => pane.resource_id)
    expect(new Set(resources).size).toBe(resources.length)
    expect(
      [...state.sessions.values()].find((row) => row.title === "Side question")?.workspace_id
    ).toBeNull()
    expect(state.checkouts.map((row) => [row.path, row.worktree_name])).toEqual([
      ["/code/app", null],
      ["/code/app/worktrees/crispy", "crispy"],
      ["/code/app/worktrees/fresh", "fresh"]
    ])
    expect(state.checkouts.every((row) => row.project_id === conformanceProjects.app)).toBe(true)
  })
})
