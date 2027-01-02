import { DEFAULT_LISTEN_PORT } from "./infra/listen-port.js"
import type { CodevisorServerConfig } from "./server-context-types.js"

export const defaultServerConfig = (
  overrides: Partial<CodevisorServerConfig> & Pick<CodevisorServerConfig, "bootId">
): CodevisorServerConfig => ({
  id: overrides.id ?? "local",
  name: overrides.name ?? "Local Codevisor",
  version: overrides.version ?? "0.1.0",
  bootId: overrides.bootId,
  processId: overrides.processId ?? process.pid,
  appOwned: overrides.appOwned ?? false,
  buildNumber: overrides.buildNumber,
  sourceRevision: overrides.sourceRevision,
  serviceManaged: overrides.serviceManaged ?? false,
  kind: overrides.kind ?? "local",
  host: overrides.host ?? "127.0.0.1",
  port: overrides.port ?? DEFAULT_LISTEN_PORT,
  directPathEnabled: overrides.directPathEnabled ?? true,
  worktreeNameStyle: overrides.worktreeNameStyle ?? "production",
  auth: overrides.auth ?? {
    allowLocalhostWithoutAuth: true,
    requireBearerToken: false
  },
  onShutdownRequested: overrides.onShutdownRequested,
  onStartupWork: overrides.onStartupWork,
  updater: overrides.updater,
  restartSnapshotPath: overrides.restartSnapshotPath,
  pausedTurnsPath: overrides.pausedTurnsPath,
  sandboxPausePath: overrides.sandboxPausePath,
  storageMovePath: overrides.storageMovePath,
  sessionActivity: overrides.sessionActivity,
  screenSharing: overrides.screenSharing,
  desktops: overrides.desktops,
  desktop: overrides.desktop,
  screen: overrides.screen,
  simulators: overrides.simulators,
  cloud: overrides.cloud,
  icon: overrides.icon,
  workspaceGit: overrides.workspaceGit,
  signInsFromCloud: overrides.signInsFromCloud,
  firstRunProjects: overrides.firstRunProjects
})
