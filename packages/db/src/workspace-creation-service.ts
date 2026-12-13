import { randomUUID } from "node:crypto"

import { Effect } from "effect"

import { attempt } from "./errors.js"
import { canonicalUuid } from "./ids.js"
import { workspaceFromRow, workspacePaneFromRow } from "./row-mappers.js"
import type { ServiceContext } from "./service-context.js"
import type { CodevisorDatabaseService } from "./service.js"
import { insertSessionRow } from "./sessions-service.js"
import { navigationFor, runNavigation } from "./workspaces-service.js"

export const makeWorkspaceCreationService = (
  context: ServiceContext
): Pick<CodevisorDatabaseService, "createWorkspaceWithSession"> => {
  const { sqlite, getSession } = context
  const nav = navigationFor(context)

  return {
    createWorkspaceWithSession: (request) =>
      attempt("createWorkspaceWithSession", () =>
        sqlite.transaction(() =>
          runNavigation(
            Effect.gen(function* () {
              const rows = nav.rows
              const workspaceId = canonicalUuid(request.workspace.id ?? randomUUID())
              const workspace =
                (yield* rows.workspace(workspaceId)) ??
                (yield* nav.upsertWorkspace({ ...request.workspace, id: workspaceId }))
              const sessionId = canonicalUuid(request.session.id ?? randomUUID())
              if ((yield* rows.session(sessionId)) === undefined) {
                insertSessionRow(context, {
                  ...request.session,
                  id: sessionId,
                  workspaceId: workspace.id
                })
              }
              const session = (yield* rows.session(sessionId))!
              const { paneId } = yield* nav.placeSessionInNewWorkspace(
                workspace.id,
                workspace.project_id,
                session,
                request.pane
              )
              return {
                workspace: workspaceFromRow((yield* rows.workspace(workspace.id))!),
                session: getSession(sessionId),
                pane: workspacePaneFromRow((yield* rows.pane(paneId))!)
              }
            })
          )
        )()
      )
  }
}
