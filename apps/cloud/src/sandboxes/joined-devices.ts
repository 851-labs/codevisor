import type { Sandbox } from "@codevisor/api"

import type { SandboxAccountLink } from "./manager-deps.js"
import { isStanding } from "./records.js"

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

export const withKeptPackages = async (
  archivedIds: () => Promise<ReadonlySet<string>>,
  sandboxes: ReadonlyArray<Sandbox>
): Promise<ReadonlyArray<Sandbox>> => {
  if (!sandboxes.some((sandbox) => sandbox.state === "archived")) return sandboxes
  const kept = await archivedIds()
  return sandboxes.map((sandbox) =>
    sandbox.state === "archived" && kept.has(sandbox.id)
      ? { ...sandbox, keptInCloud: true }
      : sandbox
  )
}
