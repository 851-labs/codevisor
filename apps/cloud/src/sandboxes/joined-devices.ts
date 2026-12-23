import type { Sandbox } from "@codevisor/api"

import type { SandboxAccountLink } from "./manager-deps.js"
import { isStanding, type StoredSandbox } from "./records.js"

export const withJoinedDevices = async (
  account: Pick<SandboxAccountLink, "redeemedDevices">,
  sandboxes: ReadonlyArray<Sandbox>
): Promise<ReadonlyArray<Sandbox>> => {
  const joining = sandboxes.filter(
    (sandbox) => sandbox.deviceId === undefined && isStanding(sandbox)
  )
  if (joining.length === 0) return sandboxes
  const devices = await account.redeemedDevices(joining.map((sandbox) => sandbox.id))
  return sandboxes.map((sandbox) => {
    const deviceId = sandbox.deviceId === undefined ? devices.get(sandbox.id) : undefined
    return deviceId === undefined ? sandbox : { ...sandbox, deviceId }
  })
}

const needsPackage = (sandbox: StoredSandbox) =>
  sandbox.state === "archived" ||
  ((sandbox.state === "bootstrapping" ||
    sandbox.state === "syncing" ||
    sandbox.state === "cloning") &&
    sandbox.replacingDevice !== undefined &&
    sandbox.restoreFrom === sandbox.id &&
    sandbox.deviceId !== undefined &&
    sandbox.deviceId !== sandbox.replacingDevice &&
    sandbox.restoresWorkspace === true)

export const withKeptPackages = async (
  archivedIds: () => Promise<ReadonlySet<string>>,
  sandboxes: ReadonlyArray<Sandbox>
): Promise<ReadonlyArray<Sandbox>> => {
  if (!sandboxes.some(needsPackage)) return sandboxes
  const kept = await archivedIds()
  return sandboxes.map((sandbox) =>
    needsPackage(sandbox) && (sandbox.cloudRecovery || kept.has(sandbox.id))
      ? { ...sandbox, keptInCloud: true }
      : sandbox
  )
}
