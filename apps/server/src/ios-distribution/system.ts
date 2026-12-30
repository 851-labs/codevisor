import { realpath } from "node:fs/promises"

import { IOS_DISTRIBUTION_FLAG } from "@codevisor/api"

import { enabledFeatureFlags } from "../infra/feature-flags.js"
import { resolveSessionCwdOrFail } from "../routes/session-workspace.js"
import {
  getProjectOrFail,
  run,
  type CloudServerControl,
  type CodevisorServerServices
} from "../server-context.js"
import { makeBuildAudience } from "./build-audience.js"
import { delivery } from "./delivery.js"
import { makeIOSService } from "./service.js"
import { archiveApp, phones, signingStatus } from "./xcode.js"

export const systemIOSDistribution = (
  services: Pick<CodevisorServerServices, "db" | "checkouts">,
  serverId: string,
  cloud: CloudServerControl | undefined
) =>
  makeIOSService({
    machineId: serverId,
    canShow: makeBuildAudience(serverId, (sessionId) =>
      run(services.db.getSessionSummary(sessionId))
    ),
    enabled: async () =>
      process.platform === "darwin" &&
      (await enabledFeatureFlags(services.db)).has(IOS_DISTRIBUTION_FLAG),
    workspace: async (sessionId) => {
      const session = await run(services.db.getSessionSummary(sessionId))
      if (session.isArchived) throw new Error("Restore this chat before building.")
      const project = await getProjectOrFail(services.db, session.projectId)
      const path = await resolveSessionCwdOrFail(services, serverId, project, session.worktreeName)
      return realpath(path)
    },
    signing: signingStatus,
    phones,
    archive: archiveApp,
    cloud: () => delivery(cloud)
  })
