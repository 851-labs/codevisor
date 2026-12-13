import { randomUUID } from "node:crypto"

import { isoTimestamp, type NavigationSnapshot } from "@codevisor/api"
import {
  navigation,
  type Navigation,
  type NavigationRefusal,
  type NavigationRows,
  type SessionPlaceChange,
  type StoredPane,
  type StoredWorkspace
} from "@codevisor/navigation-store"
import type Database from "better-sqlite3"
import { Cause, Effect, Exit } from "effect"

import { checkoutRows } from "./checkout-rows.js"
import type { DatabaseError } from "./errors.js"
import { canonicalUuid } from "./ids.js"
import { worktreeNameAt } from "./paths.js"
import { integer, nullable, rowReader, text } from "./row-reader.js"
import { workspacePaneRows, workspaceRows } from "./rows.js"
import { navigationSql } from "./sqlite-navigation-sql.js"

const storedWorkspaceRows = rowReader<StoredWorkspace>({
  id: text,
  server_id: text,
  project_id: text,
  name: text,
  has_custom_name: integer,
  is_archived: integer,
  archived_at: nullable(text),
  created_at: text,
  updated_at: nullable(text),
  sidebar_position: text,
  sidebar_order_revision: integer,
  labels: nullable(text),
  main_session_id: nullable(text),
  default_checkout_id: nullable(text)
})

const sessionPlaceRows = rowReader({
  id: text,
  project_id: text,
  workspace_id: nullable(text),
  title: text,
  title_is_user_set: integer,
  origin: text,
  is_archived: integer,
  archived_at: nullable(text),
  created_at: text,
  checkout_id: nullable(text)
})

const idRows = rowReader({ id: text })

const get = <A>(read: () => A) => Effect.sync(read)

export type Navigate = <A>(
  change: (navigation: Navigation) => Effect.Effect<A>
) => Effect.Effect<A, DatabaseError | NavigationRefusal>

export interface NavigationService {
  readonly getNavigationSnapshot: Effect.Effect<NavigationSnapshot, DatabaseError>
  readonly navigate: Navigate
}

const sessionColumns = [
  "workspace_id",
  "title",
  "title_is_user_set",
  "is_archived",
  "archived_at"
] as const satisfies ReadonlyArray<keyof SessionPlaceChange>

export const sqliteNavigationRows = (sqlite: Database.Database): NavigationRows => {
  const statements = new Map<string, Database.Statement>()
  const prepared = (source: string): Database.Statement => {
    let statement = statements.get(source)
    if (statement === undefined) {
      statement = sqlite.prepare(source)
      statements.set(source, statement)
    }
    return statement
  }
  const run = (source: string, ...values: ReadonlyArray<unknown>) =>
    Effect.sync(() => {
      prepared(source).run(...values)
    })

  return {
    workspace: (id) => get(() => workspaceRows.maybe(prepared(navigationSql.workspace).get(id))),
    workspaces: get(() => workspaceRows.all(prepared(navigationSql.workspaces).all())),
    storedWorkspace: (id) =>
      get(() => storedWorkspaceRows.maybe(prepared(navigationSql.storedWorkspace).get(id))),
    putWorkspace: (row) => run(navigationSql.putWorkspace, row),
    deleteWorkspace: (id) => get(() => prepared(navigationSql.deleteWorkspace).run(id).changes > 0),

    pane: (id) => get(() => workspacePaneRows.maybe(prepared(navigationSql.pane).get(id))),
    panes: get(() => workspacePaneRows.all(prepared(navigationSql.panes).all())),
    putPane: (row: StoredPane) => run(navigationSql.putPane, row),
    deletePane: (id) => run(navigationSql.deletePane, id),

    checkouts: get(() => checkoutRows.all(prepared(navigationSql.checkouts).all())),
    checkoutAt: (serverId, path) =>
      get(() => checkoutRows.maybe(prepared(navigationSql.checkoutAt).get(serverId, path))),
    insertCheckout: (checkout) => run(navigationSql.insertCheckout, checkout),
    worktreeId: (projectId, serverId, name) =>
      get(
        () =>
          idRows.maybe(prepared(navigationSql.worktreeId).get(projectId, serverId, name))?.id ??
          null
      ),

    session: (id) => get(() => sessionPlaceRows.maybe(prepared(navigationSql.session).get(id))),
    sessionsIn: (workspaceId) =>
      get(() => sessionPlaceRows.all(prepared(navigationSql.sessionsIn).all(workspaceId))),
    changeSession: (id, change) =>
      Effect.sync(() => {
        const columns = sessionColumns.filter((column) => change[column] !== undefined)
        if (columns.length === 0) return
        const assignments = columns.map((column) => `${column} = @${column}`).join(", ")
        prepared(`update sessions set ${assignments} where id = @id`).run({ ...change, id })
      })
  }
}

export const runNavigation = <A>(effect: Effect.Effect<A>): A => {
  const exit = Effect.runSyncExit(effect)
  if (Exit.isSuccess(exit)) return exit.value
  throw Cause.squash(exit.cause)
}

export const checkoutNaming = {
  newId: randomUUID,
  now: isoTimestamp,
  canonicalId: canonicalUuid,
  worktreeNameAt
}

export interface SqliteNavigationOptions {
  readonly serverId: string
  readonly afterWorkspaceArchive: (workspaceId: string, changedAt: string) => void
}

export const sqliteNavigation = (
  sqlite: Database.Database,
  options: SqliteNavigationOptions
): Navigation =>
  navigation(sqliteNavigationRows(sqlite), {
    serverId: options.serverId,
    canonicalId: canonicalUuid,
    newId: randomUUID,
    now: isoTimestamp,
    clock: Date.now,
    worktreeNameAt,
    projectExists: (projectId) =>
      Effect.sync(() => sqlite.prepare(navigationSql.project).get(projectId) !== undefined),
    afterWorkspaceArchive: (workspaceId, changedAt) =>
      Effect.sync(() => options.afterWorkspaceArchive(workspaceId, changedAt))
  })
