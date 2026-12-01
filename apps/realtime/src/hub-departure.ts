import { isoTimestamp } from "@codevisor/api"

import type { HubMetrics } from "./hub-metrics.js"
import { announceExpired, type HubNoticesPort } from "./hub-notices.js"
import type { HubRoles } from "./hub-roles.js"
import { machineRow, type SocketAttachment } from "./hub-schema.js"

export interface DeparturePort extends HubNoticesPort {
  readonly roles: HubRoles
  readonly metrics: HubMetrics
  readonly ensureAlarm: (deadline: number) => Promise<void>
}

export const recordDeparture = (port: DeparturePort, socket: WebSocket): void => {
  const attachment = port.net.attachment(socket)
  if (attachment === undefined || !attachment.helloDone) return

  port.net.deactivate(socket)
  if (isStaleMachine(port, attachment) || hasSurvivors(port, attachment, socket)) return

  if (attachment.kind === "machine") markMachineGone(port, attachment.deviceId!)
  port.metrics.sessionEnd(attachment)
  const deadline = port.resume.markDisconnected(attachment.connectionId, Date.now())
  if (deadline !== undefined) {
    void port.ensureAlarm(deadline)
    return
  }
  announceExpired(port, expiredSession(attachment))
}

const isStaleMachine = (port: DeparturePort, attachment: SocketAttachment): boolean => {
  if (attachment.kind !== "machine") return false

  const activeGeneration = machineRow(port.sql, attachment.deviceId!)?.active_generation
  return (attachment.machineGeneration ?? 0) !== activeGeneration
}

const hasSurvivors = (port: DeparturePort, attachment: SocketAttachment, socket: WebSocket) =>
  port.net
    .byConnectionId(attachment.connectionId)
    .some((candidate) => candidate !== socket && port.net.isRoutable(candidate))

const markMachineGone = (port: DeparturePort, deviceId: string): void => {
  port.sql.exec(markMachineSeenSql, isoTimestamp(), deviceId)
  port.roles.gone(deviceId, Date.now())
}

const expiredSession = (attachment: SocketAttachment) => ({
  connection_id: attachment.connectionId,
  kind: attachment.kind,
  device_id: attachment.deviceId ?? "",
  public_key: attachment.publicKey ?? null,
  resume_token_hash: "",
  expires_at: null
})

const markMachineSeenSql = "UPDATE machines SET last_seen_at = ? WHERE device_id = ?"
