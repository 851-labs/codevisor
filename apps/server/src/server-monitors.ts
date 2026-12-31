import { SHARED_ACCOUNTS_NAMESPACE } from "@codevisor/api"

import { copyMissedMedia } from "./feed/feed-media.js"
import { FLEET_OUTBOX_RETRY_MS, forgetOldFleetDeliveries } from "./infra/fleet-outbox.js"
import { startWorkspaceGitMonitor, type WorkspaceGitMonitor } from "./infra/workspace-git.js"
import { backfillProjectRepoUrls } from "./routes/project-repo-identity.js"
import { reconcileStaleStreamingTurns } from "./routes/sessions.js"
import { swallowError, workspaceGitCheckout } from "./server-context.js"
import type {
  CodevisorServerConfig,
  CodevisorServerServices,
  EventFanout,
  RouteState
} from "./server-context.js"

const staleTurnSweepMs = 60_000

export const startWorkspaceGitMonitorIfEnabled = (
  services: CodevisorServerServices,
  config: CodevisorServerConfig,
  fanout: EventFanout
): WorkspaceGitMonitor | undefined => {
  if (config.workspaceGit !== true) return undefined
  return startWorkspaceGitMonitor({
    db: services.db,
    fanout,
    checkout: (workspace) => workspaceGitCheckout(services, config.id, workspace),
    environment: (directory) => services.checkouts.gitEnvironment(directory),
    headOf: services.checkouts.gitHead,
    pullRequestOf: services.checkouts.findPullRequest
  })
}

/* v8 ignore start */
export const startStaleTurnSweep = (
  services: CodevisorServerServices,
  fanout: EventFanout,
  routeState: RouteState,
  serverId: string
): NodeJS.Timeout => {
  const sweep = setInterval(() => {
    void reconcileStaleStreamingTurns(services, fanout, routeState, serverId).catch(swallowError)
    void backfillProjectRepoUrls(services, serverId, fanout).catch(swallowError)
  }, staleTurnSweepMs)
  sweep.unref()
  return sweep
}
/* v8 ignore stop */

export const subscribeEnvironmentUploads = (
  services: CodevisorServerServices,
  fanout: EventFanout
) =>
  fanout.subscribe(({ kind, subjectId }) => {
    const accountsChanged = kind === "sync.changed" && subjectId === SHARED_ACCOUNTS_NAMESPACE
    if (accountsChanged || kind.startsWith("project.")) services.sandboxes?.environmentChanged?.()
  })

export const subscribeSessionActivity = (
  config: CodevisorServerConfig,
  fanout: EventFanout,
  activeSessionIds: Set<string>
): (() => void) | undefined => {
  if (!config.sessionActivity) return undefined
  return fanout.subscribe((event) => {
    if (event.kind !== "session.attention.updated") return
    const payload = event.payload
    if (
      typeof payload !== "object" ||
      payload === null ||
      !("sidebarState" in payload) ||
      typeof payload.sidebarState !== "string"
    ) {
      return
    }
    const active = payload.sidebarState === "inProgress"
    if (active) {
      if (activeSessionIds.has(event.subjectId)) return
      activeSessionIds.add(event.subjectId)
    } else {
      if (!activeSessionIds.delete(event.subjectId)) return
    }
    config.sessionActivity?.update(event.subjectId, active)
  })
}

const FEED_MEDIA_RETRY_MS = 5 * 60_000

export const startFleetRetries = (
  services: CodevisorServerServices,
  config: CodevisorServerConfig,
  flush: () => Promise<void>
): (() => void) => {
  /* v8 ignore next 4 */
  const deliveries = setInterval(() => {
    void flush().catch(swallowError)
    void forgetOldFleetDeliveries(services).catch(swallowError)
  }, FLEET_OUTBOX_RETRY_MS)
  /* v8 ignore next 3 */
  const feedMedia = setInterval(() => {
    void copyMissedMedia(services, config).catch(swallowError)
  }, FEED_MEDIA_RETRY_MS)
  deliveries.unref()
  feedMedia.unref()
  return () => {
    clearInterval(deliveries)
    clearInterval(feedMedia)
  }
}

export const startSharedAccountSweep = (
  services: CodevisorServerServices,
  reconcile: () => void
): NodeJS.Timeout | undefined => {
  if (!services.sharedAccounts) return undefined
  return setInterval(reconcile, 30_000)
}
