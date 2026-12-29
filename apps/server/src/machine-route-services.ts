import type { MachineRouteServices } from "@codevisor/machine-routes"

import type { CodevisorServerServices } from "./server-context-types.js"
import { run } from "./server-http.js"
import { folderOwnedBranch } from "./workspace-owned-branch.js"

export const machineRouteServices = (services: CodevisorServerServices): MachineRouteServices => ({
  files: services.files,
  checkouts: services.checkouts,
  terminal: services.terminal,
  sessionCwd: async (sessionId) =>
    services.sessionCwd?.(sessionId) ?? (await run(services.db.getSessionSummary(sessionId))).cwd,
  ownedBranch: (folder) => folderOwnedBranch(services, folder)
})
