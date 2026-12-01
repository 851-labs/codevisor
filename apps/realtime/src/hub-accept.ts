import type { ConnectingCredential, HubRevocations } from "./hub-revocations.js"
import type { SocketAttachment } from "./hub-schema.js"

export const HUB_KIND_HEADER = "X-Codevisor-Kind"
export const HUB_DEVICE_ID_HEADER = "X-Codevisor-Device-Id"
export const HUB_SESSION_HEADER = "X-Codevisor-Session-Id"
export const HUB_ISSUED_AT_HEADER = "X-Codevisor-Issued-At"

export const sessionTag = (sessionId: string): string => `session:${sessionId}`

export const acceptHubSocket = (
  ctx: DurableObjectState,
  revocations: HubRevocations,
  request: Request
): Response => {
  const credential = connectingCredential(request)
  if (typeof credential === "string") return new Response(credential, { status: 400 })
  if (revocations.refuses(credential)) return new Response("credential revoked", { status: 401 })

  const pair = new WebSocketPair()
  const [client, server] = [pair[0], pair[1]]
  const attachment = newAttachment(credential)
  ctx.acceptWebSocket(server, socketTags(attachment))
  server.serializeAttachment(attachment)
  return new Response(null, { status: 101, webSocket: client })
}

const connectingCredential = (request: Request): ConnectingCredential | string => {
  const kind = request.headers.get(HUB_KIND_HEADER)
  if ((kind !== "app" && kind !== "machine") || request.headers.get("Upgrade") !== "websocket") {
    return "expected authenticated websocket upgrade"
  }
  const deviceId = request.headers.get(HUB_DEVICE_ID_HEADER) ?? undefined
  if (kind === "machine" && deviceId === undefined) {
    return "machine connections require a device id"
  }
  return {
    kind,
    deviceId,
    sessionId: request.headers.get(HUB_SESSION_HEADER) ?? undefined,
    issuedAtMs: Number(request.headers.get(HUB_ISSUED_AT_HEADER) ?? Date.now())
  }
}

const newAttachment = (credential: ConnectingCredential): SocketAttachment => ({
  kind: credential.kind,
  connectionId: crypto.randomUUID(),
  issuedAtMs: credential.issuedAtMs,
  helloDone: false,
  ...(credential.deviceId === undefined ? {} : { deviceId: credential.deviceId }),
  ...(credential.sessionId === undefined ? {} : { sessionId: credential.sessionId })
})

const socketTags = (attachment: SocketAttachment): string[] => [
  attachment.kind,
  `conn:${attachment.connectionId}`,
  ...(attachment.kind === "machine" ? [`machine:${attachment.deviceId}`] : []),
  ...(attachment.sessionId === undefined ? [] : [sessionTag(attachment.sessionId)])
]
