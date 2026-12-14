import type { IncomingMessage, ServerResponse } from "node:http"

import type { TerminalCreateRequest, Workspace } from "@codevisor/api"
import { routeTerminals as routeMachineTerminals } from "@codevisor/machine-routes"

import { HttpFailure, run, type CodevisorServerServices } from "../server-context.js"

const archivedWorkspaceCheck = async (
  services: CodevisorServerServices,
  payload: TerminalCreateRequest
): Promise<() => Promise<boolean>> => {
  const key = payload.sessionId.toLowerCase()
  const sessions = await run(services.db.listSessions)
  const session = sessions.find((candidate) =>
    [candidate.id, candidate.agentSessionId].some(
      (id) =>
        id !== undefined && (key === id.toLowerCase() || key.startsWith(`${id.toLowerCase()}:`))
    )
  )
  const panes = await run(services.db.listWorkspacePanes)
  const pane = panes.find(
    (candidate) => candidate.paneType === "terminal" && candidate.resourceId?.toLowerCase() === key
  )
  const isArchivedWorkspace = (workspace: Workspace): boolean =>
    workspace.isArchived &&
    (workspace.id === pane?.workspaceId || workspace.id === session?.workspaceId)
  return async () => (await run(services.db.listWorkspaces)).some(isArchivedWorkspace)
}

export const routeTerminals = (
  services: CodevisorServerServices,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL
): Promise<boolean> => {
  let archived: (() => Promise<boolean>) | undefined
  return routeMachineTerminals(services.terminal, request, response, url, {
    before: async (payload) => {
      archived = await archivedWorkspaceCheck(services, payload)
      if (await archived()) {
        throw new HttpFailure(409, "Restore the workspace before starting a terminal")
      }
    },
    after: async (_payload, terminalId) => {
      if (archived === undefined || !(await archived())) return
      await run(services.terminal.closeTerminal(terminalId))
      throw new HttpFailure(409, "Workspace was archived while starting the terminal")
    }
  })
}
