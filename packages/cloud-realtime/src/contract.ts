import { z } from "zod"

export const REALTIME_INTERNAL_PREFIX = "/internal/v1"
export const LOCATION_HINT_HEADER = "x-codevisor-location-hint"

export const CONNECT_TICKET_HEADER = "x-codevisor-ticket"
export const CONNECT_TICKET_QUERY = "ticket"
export const TUNNEL_ENDPOINT_HEADER = "x-codevisor-tunnel-endpoint"
export const CONNECT_TICKET_PATH = "/api/realtime/tickets"

export const OAUTH_ITEM_TTL_MS = 5 * 60 * 1000

export const CHAT_COMMAND_TTL_MS = 7 * 24 * 60 * 60 * 1000

export const ChatChangedBody = z.object({ revision: z.number().int().nonnegative() })

export const ChatCommandBody = z.object({
  sealedKey: z.string().max(4096).optional(),
  chatId: z.string().min(1).max(200),
  sealed: z.string().min(1).max(4_000_000)
})
export type ChatCommand = z.infer<typeof ChatCommandBody>

export const ChatCommandOutcomeBody = z.object({
  outcome: z.enum(["queued", "unknown-device", "full"])
})
export type ChatCommandOutcome = z.infer<typeof ChatCommandOutcomeBody>

const MACHINE_ICON = /^[a-z0-9]+(?:\.[a-z0-9]+)*$/

export const isMachineIcon = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 64 && MACHINE_ICON.test(value)

export interface MachineUpdate {
  readonly name?: string
  readonly icon?: string
}

export interface MachineOrigin {
  readonly addedBy: { readonly deviceId: string; readonly name: string }
  readonly ephemeralProvider: string | null
}

export interface OAuthCallbackItem {
  readonly state: string
  readonly code?: string
  readonly iss?: string
  readonly error?: string
}

export type OAuthDeliveryOutcome =
  | "finished"
  | "failed"
  | "unconfirmed"
  | "offline"
  | "unknown-device"
  | "full"

export interface OAuthDelivery {
  readonly outcome: OAuthDeliveryOutcome
  readonly machineName?: string
  readonly error?: string
}

export interface LegacyInbox {
  readonly id: string
  readonly plugin: string
  readonly accountId: string
  readonly ingress: string
  readonly createdAt: number
  readonly routes: Readonly<Record<string, ReadonlyArray<string>>>
}

export interface LegacyTunnelEndpoint {
  readonly endpointId: string
  readonly deviceId: string
  readonly kind: string
}

export interface LegacyAccount {
  readonly inboxes: ReadonlyArray<LegacyInbox>
  readonly tunnelEndpoints: ReadonlyArray<LegacyTunnelEndpoint>
}

export interface SentryInstallation {
  readonly uuid: string
  readonly organizationId: string
}

export interface ConnectTicketResponse {
  readonly ticket: string
  readonly expiresAt: string
}

export const OAuthCallbackItemBody = z.object({
  state: z.string().min(1).max(1_024),
  code: z.string().max(4_096).optional(),
  iss: z.string().max(2_048).optional(),
  error: z.string().max(2_048).optional()
})

export const OAuthDeliveryBody = z.object({
  outcome: z.enum(["finished", "failed", "unconfirmed", "offline", "unknown-device", "full"]),
  machineName: z.string().optional(),
  error: z.string().optional()
})

export const MachineUpdateBody = z.object({
  name: z.string().min(1).max(120).optional(),
  icon: z.string().max(64).optional()
})

export const MachineOriginBody = z.object({
  addedBy: z.object({ deviceId: z.string().min(1).max(200), name: z.string().max(200) }),
  ephemeralProvider: z.string().max(32).nullable()
})

export const SessionRevocationBody = z.object({
  sessionIds: z.array(z.string().min(1).max(200)).max(1_000)
})

const LegacyInboxBody = z.object({
  id: z.string().min(1).max(100),
  plugin: z.string().min(1).max(200),
  accountId: z.string().max(200),
  ingress: z.string().min(1).max(200),
  createdAt: z.number().int(),
  routes: z.record(z.string(), z.array(z.string().regex(/^[0-9a-f]{64}$/)))
})

const LegacyTunnelEndpointBody = z.object({
  endpointId: z.string().regex(/^[0-9a-f]{64}$/),
  deviceId: z.string().min(1).max(200),
  kind: z.string().min(1).max(20)
})

export const LegacyAccountBody = z.object({
  inboxes: z.array(LegacyInboxBody).max(5_000),
  tunnelEndpoints: z.array(LegacyTunnelEndpointBody).max(5_000)
})

export const SentryInstallationsBody = z.object({
  installations: z
    .array(
      z.object({ uuid: z.string().min(1).max(100), organizationId: z.string().min(1).max(100) })
    )
    .max(5_000)
})

export const accountPath = (userId: string, path = ""): string =>
  `${REALTIME_INTERNAL_PREFIX}/accounts/${encodeURIComponent(userId)}${path}`

export const sentryInstallationsPath = `${REALTIME_INTERNAL_PREFIX}/sentry-installations/import`
