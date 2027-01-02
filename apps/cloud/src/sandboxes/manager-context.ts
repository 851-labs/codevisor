import { reconnectWorkspace } from "../chats/reconnect-workspace.js"
import { sandboxCloudUrl, type CloudEnv } from "../env.js"
import { removeMachine } from "../machine-removal.js"
import { accountRealtime } from "../realtime.js"
import { catalog } from "./catalog.js"
import { machineEnvironment } from "./environment.js"
import { mintSandboxInvite, redeemedSandboxDevices } from "./invites.js"
import type { CloudBootstrap, ManagerDeps } from "./manager-deps.js"
import { sandboxManager, type SandboxManager } from "./manager.js"
import { isStanding, sandboxRecords } from "./records.js"
import { confirmAllUnseen } from "./retry-deletion.js"
import type { SandboxServices } from "./services.js"

export interface ManagerContext {
  readonly deps: ManagerDeps
  readonly manager: SandboxManager
}

export const managerContext = (
  env: CloudEnv,
  services: SandboxServices,
  userId: string
): ManagerContext => {
  const records = sandboxRecords(services.store, userId)
  const realtime = accountRealtime(env, userId)
  let manager: SandboxManager | undefined
  const deps: ManagerDeps = {
    services,
    userId,
    records,
    catalog: catalog({
      services,
      userId,
      sandboxesUsing: async (accountId) =>
        (await records.list()).filter(
          (sandbox) => sandbox.accountId === accountId && isStanding(sandbox)
        ).length,
      accountReplaced: async (accountId) => manager?.retryDeletions(accountId),
      retireSandboxes: async (accountId) => {
        const standing = (await records.list()).filter(
          (sandbox) => sandbox.accountId === accountId && isStanding(sandbox)
        )
        await confirmAllUnseen(deps, standing)
        for (const { id } of standing) await manager?.destroy(id)
      }
    }),
    environment: machineEnvironment(services.store, userId),
    account: {
      reconnect: (workspaceId, deviceId, chatKey) =>
        reconnectWorkspace(env, userId, workspaceId, deviceId, chatKey),
      presences: (mode) => realtime.listMachines(mode),
      invite: (provider, sandboxId) =>
        mintSandboxInvite(env, userId, provider, sandboxId, services.runtime.clock.now()),
      redeemedDevices: (sandboxIds, since) =>
        redeemedSandboxDevices(env, userId, sandboxIds, since),
      remove: async (deviceId) => {
        await removeMachine(env, userId, deviceId)
      }
    },
    bootstrap: cloudBootstrap(env),
    log: (sandboxId, lines) => services.store.appendLog(userId, sandboxId, lines)
  }
  manager = sandboxManager(deps)
  return { deps, manager }
}

const cloudBootstrap = (env: CloudEnv): CloudBootstrap => {
  const instance = env.SANDBOX_DEV_INSTANCE
  return {
    ...(env.SANDBOX_INSTALL_URL === undefined ? {} : { installUrl: env.SANDBOX_INSTALL_URL }),
    ...(env.SANDBOX_SERVER_ARCHIVE_BASE === undefined
      ? {}
      : {
          installEnvironment: {
            CODEVISOR_SERVER_ARCHIVE_BASE: env.SANDBOX_SERVER_ARCHIVE_BASE,
            CODEVISOR_VERSION: "dev"
          }
        }),
    serverEnvironment: {
      CODEVISOR_CLOUD_SIGN_INS: "1",
      ...(instance === undefined
        ? {}
        : {
            CODEVISOR_DEV_INSTANCE_ID: `${instance}-sandbox`,
            CODEVISOR_DEV_CLOUD_URL: sandboxCloudUrl(env)
          })
    }
  }
}
