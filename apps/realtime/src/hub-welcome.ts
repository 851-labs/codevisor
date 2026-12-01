import {
  type AppHello,
  CLOUD_PROTOCOL_VERSION,
  type CloudMachinePresence,
  type CloudRelayInfo,
  type CloudTunnelRollout,
  encodeCloudFrame,
  type HubToApp,
  type HubToMachine,
  ROLES_FEATURE
} from "@codevisor/api"

import type { SocketAttachment } from "./hub-schema.js"

export interface WelcomeHead {
  t: "welcome"
  protocol: number
  connectionId: string
}

export interface WelcomeMachines {
  machines?: CloudMachinePresence[]
}

export interface WelcomeResume {
  resume: string
  resumed?: true
}

export const welcomeHead = (connectionId: string): WelcomeHead => ({
  t: "welcome",
  protocol: CLOUD_PROTOCOL_VERSION,
  connectionId
})

export const resumeFields = (token: string, resumed: boolean): WelcomeResume => ({
  resume: token,
  ...(resumed ? { resumed: true as const } : {})
})

export const answerPing = (socket: WebSocket): void => {
  socket.send(encodeCloudFrame({ t: "pong" }))
}

export const adoptAppIdentity = (
  attachment: SocketAttachment,
  frame: typeof AppHello.Type
): void => {
  attachment.deviceId = frame.device.deviceId
  attachment.publicKey = frame.device.publicKey
}

export const completeHello = (socket: WebSocket, attachment: SocketAttachment): void => {
  attachment.helloDone = true
  socket.serializeAttachment(attachment)
}

export interface AdoptedSession {
  readonly token: string
  readonly resumed: boolean
}

export interface TunnelWelcome {
  readonly relays: CloudRelayInfo[]
  readonly tunnel: CloudTunnelRollout
}

export const appWelcome = (
  connectionId: string,
  machines: CloudMachinePresence[],
  session: AdoptedSession,
  tunnel: TunnelWelcome
): HubToApp => ({
  ...welcomeHead(connectionId),
  machines,
  ...resumeFields(session.token, session.resumed),
  ...tunnel
})

export const machineWelcome = (
  connectionId: string,
  peerMachines: CloudMachinePresence[] | undefined,
  session: AdoptedSession,
  tunnel: TunnelWelcome
): HubToMachine => ({
  ...welcomeHead(connectionId),
  ...resumeFields(session.token, session.resumed),
  ...(peerMachines === undefined ? {} : { machines: peerMachines }),
  ...tunnel,
  features: [ROLES_FEATURE]
})
