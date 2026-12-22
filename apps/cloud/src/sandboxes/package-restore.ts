import type { Sandbox } from "@codevisor/api"
import { parseSealedPackage } from "@codevisor/cloud-crypto/sealed-package"

import type { ManagerDeps } from "./manager-deps.js"
import type { SandboxReach } from "./sandbox-reach.js"

export const SANDBOX_RESTORE_PATH = "/v1/sandbox-restore"
const HANDOVER_POLL_MS = 3000
const HANDOVER_WAIT_MS = 15 * 60 * 1000

export const restoreFromPackage = async (
  deps: ManagerDeps,
  reach: SandboxReach,
  sandbox: Sandbox & { readonly restoreFrom: string },
  remoteProjectId: string,
  say: (line: string) => Promise<void>,
  beforeRestore: () => Promise<void>
): Promise<void> => {
  const deviceId = sandbox.deviceId
  if (deviceId === undefined) throw new Error("The sandbox didn't join your account")
  await say("Waiting for one of your devices to hand the saved chats and work to the sandbox")
  await untilSharedWith(deps, sandbox.restoreFrom, deviceId)
  const archived = await deps.records.existing(sandbox.restoreFrom)
  await beforeRestore()
  const restored = await askToRestore(deps, reach, deviceId, {
    archivedId: archived.id,
    sandboxId: sandbox.id,
    remoteProjectId,
    name: archived.name,
    provider: archived.provider,
    ...(archived.workspaceId === undefined ? {} : { workspaceId: archived.workspaceId })
  })
  await say(`Restored its saved chats and work: ${JSON.stringify(restored)}`)
}

const askToRestore = async (
  deps: ManagerDeps,
  reach: SandboxReach,
  deviceId: string,
  request: { readonly archivedId: string; readonly [field: string]: unknown }
): Promise<unknown> => {
  try {
    if (reach.savedWork) {
      await reach.savedWork(request)
      return { work: true }
    }
    return await reach.request("POST", SANDBOX_RESTORE_PATH, request)
  } catch (cause) {
    await deps.services.store.releaseArchive(deps.userId, request.archivedId, deviceId)
    throw cause
  }
}

const untilSharedWith = async (
  deps: ManagerDeps,
  archivedId: string,
  deviceId: string
): Promise<void> => {
  const { clock } = deps.services.runtime
  const deadline = clock.now() + HANDOVER_WAIT_MS
  while (clock.now() < deadline) {
    const stored = await deps.services.store.archive(deps.userId, archivedId)
    if (stored === undefined) throw new Error("The saved chats and work are no longer in the cloud")
    const sealed = parseSealedPackage(stored.sealed)
    if (sealed.recipients.some((recipient) => recipient.deviceId === deviceId)) return
    await clock.sleep(HANDOVER_POLL_MS)
  }
  throw new Error("None of your devices handed the saved chats and work to the sandbox in time")
}
