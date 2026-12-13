import { NavigationRefusal } from "@codevisor/navigation-store"
import { Effect } from "effect"

import { listCheckoutRows } from "./checkouts.js"
import { attempt, DatabaseError } from "./errors.js"
import { checkoutFromRow, workspaceFromRow, workspacePaneFromRow } from "./row-mappers.js"
import { workspaceRows, workspacePaneRows } from "./rows.js"
import type { ServiceContext } from "./service-context.js"
import type { CodevisorDatabaseService } from "./service.js"
import { afterWorkspaceArchive } from "./session-archive.js"
import { runNavigation, sqliteNavigation } from "./sqlite-navigation-rows.js"

export { runNavigation } from "./sqlite-navigation-rows.js"
import { navigationSql } from "./sqlite-navigation-sql.js"

export const navigationFor = (context: ServiceContext) =>
  sqliteNavigation(context.sqlite, {
    serverId: context.config.serverId,
    afterWorkspaceArchive: (workspaceId, changedAt) =>
      afterWorkspaceArchive(context.sqlite, workspaceId, changedAt)
  })

export const readWorkspaceRow = (sqlite: ServiceContext["sqlite"], id: string) =>
  workspaceRows.maybe(sqlite.prepare(navigationSql.workspace).get(id))

export const listWorkspaceRows = (sqlite: ServiceContext["sqlite"]) =>
  workspaceRows.all(sqlite.prepare(navigationSql.workspaces).all()).map(workspaceFromRow)

export const listWorkspacePanes = (sqlite: ServiceContext["sqlite"]) =>
  workspacePaneRows.all(sqlite.prepare(navigationSql.panes).all()).map(workspacePaneFromRow)

export const paneRow = (sqlite: ServiceContext["sqlite"], id: string) =>
  workspacePaneRows.maybe(sqlite.prepare(navigationSql.pane).get(id))

export const makeWorkspacesService = (
  context: ServiceContext
): Pick<
  CodevisorDatabaseService,
  | "listWorkspaces"
  | "upsertWorkspace"
  | "updateWorkspace"
  | "deleteWorkspace"
  | "getWorkspaceSnapshot"
  | "navigate"
  | "listWorkspacePanes"
  | "upsertWorkspacePane"
  | "updateWorkspacePane"
  | "reorderWorkspacePanes"
  | "deleteWorkspacePane"
  | "promoteWorkspacePaneToSession"
  | "setSessionWorkspace"
> => {
  const { sqlite } = context
  const nav = navigationFor(context)
  const inTransaction = <A>(effect: () => Effect.Effect<A>): A =>
    sqlite.transaction(() => runNavigation(effect()))()

  return {
    listWorkspaces: attempt("listWorkspaces", () => listWorkspaceRows(sqlite)),
    upsertWorkspace: (request) =>
      attempt("upsertWorkspace", () =>
        workspaceFromRow(inTransaction(() => nav.upsertWorkspace(request)))
      ),
    updateWorkspace: (id, request) =>
      attempt("updateWorkspace", () =>
        workspaceFromRow(inTransaction(() => nav.updateWorkspace(id, request)))
      ),
    deleteWorkspace: (id) =>
      attempt("deleteWorkspace", () => inTransaction(() => nav.deleteWorkspace(id))),
    getWorkspaceSnapshot: attempt("getWorkspaceSnapshot", () =>
      sqlite.transaction(() => ({
        workspaces: listWorkspaceRows(sqlite),
        panes: listWorkspacePanes(sqlite),
        checkouts: listCheckoutRows(sqlite).map(checkoutFromRow)
      }))()
    ),
    navigate: (change) =>
      Effect.try({
        try: () => inTransaction(() => change(nav)),
        catch: (cause) =>
          cause instanceof NavigationRefusal
            ? cause
            : new DatabaseError({
                operation: "navigate",
                /* v8 ignore next */
                message: cause instanceof Error ? cause.message : String(cause)
              })
      }),
    listWorkspacePanes: attempt("listWorkspacePanes", () => listWorkspacePanes(sqlite)),
    upsertWorkspacePane: (workspaceId, request) =>
      attempt("upsertWorkspacePane", () =>
        workspacePaneFromRow(inTransaction(() => nav.upsertPane(workspaceId, request)))
      ),
    updateWorkspacePane: (workspaceId, paneId, request) =>
      attempt("updateWorkspacePane", () =>
        workspacePaneFromRow(inTransaction(() => nav.updatePane(workspaceId, paneId, request)))
      ),
    reorderWorkspacePanes: (workspaceId, paneIds) =>
      attempt("reorderWorkspacePanes", () =>
        inTransaction(() => nav.reorderPanes(workspaceId, paneIds)).map(workspacePaneFromRow)
      ),
    deleteWorkspacePane: (workspaceId, paneId) =>
      attempt("deleteWorkspacePane", () =>
        inTransaction(() => nav.deletePane(workspaceId, paneId))
      ),
    promoteWorkspacePaneToSession: (workspaceId, paneId, sessionId, title) =>
      attempt("promoteWorkspacePaneToSession", () =>
        workspacePaneFromRow(
          inTransaction(() => nav.promotePane(workspaceId, paneId, sessionId, title))
        )
      ),
    setSessionWorkspace: (sessionId, workspaceId) =>
      attempt("setSessionWorkspace", () =>
        inTransaction(() => nav.setSessionWorkspace(sessionId, workspaceId))
      )
  }
}
