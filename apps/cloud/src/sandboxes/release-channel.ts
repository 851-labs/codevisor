import type { CloudMachinePresence } from "@codevisor/api"
import type { SandboxReleaseChannel } from "@codevisor/sandboxes/core"

import type { ManagerDeps } from "./manager-deps.js"

export const releaseChannelFor = async (
  deps: ManagerDeps,
  asked: SandboxReleaseChannel | undefined,
  startedBy: string | undefined
): Promise<SandboxReleaseChannel> => {
  if (asked !== undefined) return asked
  const machines = await deps.account.presences().catch(() => [])
  const starting = machines.find(({ deviceId }) => deviceId === startedBy)?.releaseChannel
  return starting ?? (await settingIn(deps)) ?? sharedBy(machines) ?? "stable"
}

const settingIn = async (deps: ManagerDeps): Promise<SandboxReleaseChannel | undefined> => {
  const settings = await deps.environment.entries("settings")
  const channel = settings.find((entry) => entry.key === "updateChannel" && entry.deleted !== true)
  return channel?.value === "alpha" || channel?.value === "stable" ? channel.value : undefined
}

const sharedBy = (
  machines: ReadonlyArray<CloudMachinePresence>
): SandboxReleaseChannel | undefined => {
  const channels = machines
    .filter(({ ephemeral }) => ephemeral === undefined)
    .flatMap(({ releaseChannel }) => releaseChannel ?? [])
  return channels.length > 0 && channels.every((channel) => channel === "alpha")
    ? "alpha"
    : undefined
}
