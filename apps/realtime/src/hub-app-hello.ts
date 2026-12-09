import type { AppHello } from "@codevisor/api"

import type { RealtimeBindings } from "./env.js"
import type { SocketAttachment } from "./hub-schema.js"
import type { HubSockets } from "./hub-sockets.js"
import { hubTunnel } from "./hub-tunnel-events.js"
import { tunnelWelcome } from "./hub-tunnel.js"

type AppHelloFrame = typeof AppHello.Type

export const claimsGrantedDevice = (attachment: SocketAttachment, frame: AppHelloFrame): boolean =>
  attachment.kind !== "connected-agent" || frame.device.deviceId === attachment.deviceId

export const appHelloTunnel = (
  sql: SqlStorage,
  net: HubSockets,
  env: Pick<RealtimeBindings, "RELAY_MAP">,
  attachment: SocketAttachment,
  frame: AppHelloFrame
) => {
  if (attachment.kind === "connected-agent") return tunnelWelcome(env, "off")

  return hubTunnel.appHello(sql, net, env, frame.device)
}
