import {
  conformanceProjects,
  conformanceServerId,
  emptyMemoryNavigation,
  memoryNavigationRows,
  runNavigationConformance,
  type ConformanceStore
} from "@codevisor/navigation-store"
import type Database from "better-sqlite3"
import { Cause, Effect, Exit } from "effect"
import { expect, it } from "vitest"

import { sqliteNavigationRows } from "./sqlite-navigation-rows.js"
import { memoryDatabase } from "./test-support.js"

const memoryStore = (): ConformanceStore => {
  const state = emptyMemoryNavigation()
  return {
    rows: memoryNavigationRows(state),
    insertSession: (row) =>
      Effect.sync(() => {
        state.sessions.set(row.id, row)
      }),
    deleteSession: (id) =>
      Effect.sync(() => {
        state.sessions.delete(id)
      })
  }
}

const sqliteStore = (sqlite: Database.Database): ConformanceStore => ({
  rows: sqliteNavigationRows(sqlite),
  insertSession: (row) =>
    Effect.sync(() => {
      sqlite
        .prepare(
          `insert into sessions (id, project_id, server_id, harness_id, title, title_is_user_set,
             origin, workspace_id, is_archived, archived_at, created_at, sidebar_state,
             sidebar_state_changed_at)
           values (@id, @project_id, @server_id, 'codex', @title, @title_is_user_set, @origin,
             @workspace_id, @is_archived, @archived_at, @created_at, 'idle', @created_at)`
        )
        .run({ ...row, server_id: conformanceServerId })
    }),
  deleteSession: (id) =>
    Effect.sync(() => {
      sqlite.prepare("delete from sessions where id = ?").run(id)
    })
})

class RolledBack extends Error {
  constructor(readonly failure: Cause.Cause<never>) {
    super("rolled back")
  }
}

const addProjects = (sqlite: Database.Database) => {
  for (const [name, id] of Object.entries(conformanceProjects)) {
    sqlite
      .prepare(
        "insert into projects (id, name, origin, created_at) values (?, ?, 'codevisor', '2026-01-01T00:00:00.000Z')"
      )
      .run(id, name)
  }
}

it("applies the navigation rules on SQLite exactly as on the reference rows", async () => {
  const { sqlite } = await memoryDatabase()
  addProjects(sqlite)
  const inTransaction = <A>(effect: Effect.Effect<A>): Exit.Exit<A> => {
    const step = sqlite.transaction(() => {
      const exit = Effect.runSyncExit(effect)
      if (Exit.isFailure(exit)) throw new RolledBack(exit.cause)
      return exit
    })
    try {
      return step()
    } catch (cause) {
      if (cause instanceof RolledBack) return Exit.failCause(cause.failure)
      throw cause
    }
  }

  const reference = runNavigationConformance(memoryStore())
  const actual = runNavigationConformance(sqliteStore(sqlite), inTransaction)

  expect(actual.steps).toEqual(reference.steps)
  expect(actual.workspaces).toEqual(reference.workspaces)
  expect(actual.panes).toEqual(reference.panes)
  expect(actual.checkouts).toEqual(reference.checkouts)
  expect(actual.sessions).toEqual(reference.sessions)
})
