import { Sandbox, isCloudHostedSandboxProvider } from "@codevisor/api"
import { Option, Schema } from "effect"

import type { SandboxBootOptions } from "../sandbox-boot.js"
import { HttpFailure } from "../server-context.js"
import { CloudSandboxError, type CloudSandboxClient } from "./cloud-sandbox-client.js"
import { FLEET_SANDBOX_AGENT } from "./sandbox-agent-start.js"
import type { Sandboxes } from "./sandboxes.js"

const decodeList = Schema.decodeUnknownOption(Schema.Array(Sandbox))

export const cloudSandboxFor = async (
  cloud: Pick<CloudSandboxClient, "exchange">,
  deviceId: string
): Promise<Sandbox | undefined> => {
  const listed = await cloud.exchange("GET", "/api/sandboxes").catch((cause: unknown) => {
    if (cause instanceof CloudSandboxError)
      throw new HttpFailure(cause.status, cause.message, cause.code, cause.details)
    throw cause
  })
  const sandboxes = decodeList(listed.body)
  if (Option.isNone(sandboxes)) throw new HttpFailure(502, "Could not read cloud sandboxes")
  return sandboxes.value.find((s) => s.deviceId === deviceId && s.state === "ready")
}

export const wakeSandboxPeer = async (
  options: Pick<SandboxBootOptions, "cloud" | "link" | "serverId" | "machineName">,
  cloud: Pick<CloudSandboxClient, "exchange">,
  local: Pick<Sandboxes, "list" | "wake">,
  machineId: string
): Promise<void> => {
  const peers = options.cloud.machines()
  const target = peers?.find((p) => (p.serverId ?? `cloud:${p.deviceId}`) === machineId)
  const origin = target?.ephemeral
  if (origin === undefined || target === undefined) return
  if (isCloudHostedSandboxProvider(origin.provider)) {
    const sandbox = await cloudSandboxFor(cloud, target.deviceId)
    if (sandbox?.power === "paused")
      await cloud.exchange("POST", `/api/sandboxes/${encodeURIComponent(sandbox.id)}/wake`, {})
    return
  }
  if (origin.ownerDeviceId === options.cloud.deviceId()) {
    await wakeLocalSandbox(local, machineId)
    return
  }
  const owner = peers?.find((p) => p.deviceId === origin.ownerDeviceId)
  if (owner === undefined) return
  await options.link.invoke(
    owner.serverId ?? `cloud:${owner.deviceId}`,
    FLEET_SANDBOX_AGENT,
    {
      action: "wake",
      machineId
    },
    { machineId: options.serverId, machineName: options.machineName() }
  )
}

export const wakeLocalSandbox = async (
  local: Pick<Sandboxes, "list" | "wake">,
  machineId: string
) => {
  const target = (await local.list()).find((s) => s.machineId === machineId && s.power === "paused")
  if (target !== undefined) await local.wake(target.id)
}
