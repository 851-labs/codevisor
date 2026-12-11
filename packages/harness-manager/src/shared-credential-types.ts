import type { CredentialCommand, CredentialCoordinationResult } from "@codevisor/api"

import { isRecord } from "./json-values.js"

const SHARED_OAUTH_HARNESSES = [
  "codex",
  "claude-code",
  "pi",
  "opencode",
  "grok-build",
  "muse-code",
  "antigravity"
] as const

export type SharedOAuthHarness = (typeof SHARED_OAUTH_HARNESSES)[number]
export type SharedCredentialKind = SharedOAuthHarness | "mcp" | "plugin"

export interface SharedTokenBundle {
  readonly authMethod?: "apiKey"
  readonly harnessId: SharedCredentialKind
  readonly subject: string
  readonly organizationId?: string
  readonly email?: string
  readonly accessToken: string
  readonly refreshToken?: string
  readonly idToken?: string
  readonly expiresAt: number
  readonly planType?: string
  readonly scopes?: ReadonlyArray<string>
  readonly providerId?: string
  readonly credential?: Readonly<Record<string, unknown>>
  readonly ownership: "managed" | "external"
}

const isOptionalString = (value: unknown): boolean =>
  value === undefined || typeof value === "string"

export const isSharedTokenBundle = (value: unknown): value is SharedTokenBundle =>
  isRecord(value) &&
  (value.harnessId === "mcp" ||
    value.harnessId === "plugin" ||
    SHARED_OAUTH_HARNESSES.some((harnessId) => harnessId === value.harnessId)) &&
  typeof value.subject === "string" &&
  typeof value.accessToken === "string" &&
  Number.isFinite(value.expiresAt) &&
  (value.ownership === "managed" || value.ownership === "external") &&
  (value.authMethod === undefined || value.authMethod === "apiKey") &&
  [
    value.organizationId,
    value.email,
    value.refreshToken,
    value.idToken,
    value.planType,
    value.providerId
  ].every(isOptionalString) &&
  (value.scopes === undefined ||
    (Array.isArray(value.scopes) && value.scopes.every((scope) => typeof scope === "string"))) &&
  (value.credential === undefined || isRecord(value.credential))

export interface SharedCredentialReference {
  readonly id: string
  readonly key: string
}

export interface CloudCredentialReference {
  readonly id: string
  readonly cloud: true
}

export type CredentialPointer = SharedCredentialReference | CloudCredentialReference

const CREDENTIAL_ID = /^[\w-]{16,100}$/
const CREDENTIAL_KEY = /^[\w-]{43}$/

export const credentialPointer = (value: unknown): CredentialPointer | undefined => {
  if (!isRecord(value) || typeof value.id !== "string" || !CREDENTIAL_ID.test(value.id))
    return undefined
  if (value.cloud === true) return { id: value.id, cloud: true }
  return typeof value.key === "string" && CREDENTIAL_KEY.test(value.key)
    ? { id: value.id, key: value.key }
    : undefined
}

export const isCloudCredential = (
  pointer: CredentialPointer
): pointer is CloudCredentialReference => "cloud" in pointer

export type CredentialCoordinator = (
  id: string,
  command: CredentialCommand
) => Promise<CredentialCoordinationResult>

type SharedCredentialFailure = "offline" | "reauthenticate" | "revoked" | "busy"

const sharedCredentialMessage = (reason: SharedCredentialFailure): string => {
  if (reason === "offline") return "Account sync is unavailable. Try again when connected."
  if (reason === "busy") return "Account is reconnecting. Try again."
  if (reason === "revoked") return "This account has been signed out."
  return "Sign in again to reconnect this account on your machines."
}

export class SharedCredentialError extends Error {
  constructor(readonly reason: SharedCredentialFailure) {
    super(sharedCredentialMessage(reason))
  }
}

export class OAuthRefreshUnavailable extends SharedCredentialError {
  constructor(readonly detail: string) {
    super("offline")
  }
}

export class OAuthRefreshRejected extends SharedCredentialError {
  constructor(
    readonly status: number,
    readonly code: string | undefined
  ) {
    super("reauthenticate")
  }
}

const CREDENTIAL_FIELDS = new Set(["credential", "oauthCredential"])

export const withCloudPointers = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withCloudPointers)
  if (!isRecord(value)) return value
  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [
      key,
      CREDENTIAL_FIELDS.has(key) ? cloudPointerFor(inner) : withCloudPointers(inner)
    ])
  )
}

const cloudPointerFor = (credential: unknown): unknown => {
  const pointer = credentialPointer(credential)
  if (pointer === undefined) return withCloudPointers(credential)
  return { id: pointer.id, cloud: true }
}

const pointersIn = (value: unknown): ReadonlyArray<CredentialPointer> => {
  if (Array.isArray(value)) return value.flatMap(pointersIn)
  if (!isRecord(value)) return []
  return Object.entries(value).flatMap(([key, inner]) => {
    const pointer = CREDENTIAL_FIELDS.has(key) ? credentialPointer(inner) : undefined
    return pointer === undefined ? pointersIn(inner) : [pointer]
  })
}

export const holdsCloudPointer = (value: unknown): boolean =>
  pointersIn(value).some(isCloudCredential)

export const sealedReferenceIn = (
  value: unknown,
  credentialId: string
): SharedCredentialReference | undefined =>
  pointersIn(value).find(
    (pointer): pointer is SharedCredentialReference =>
      pointer.id === credentialId && !isCloudCredential(pointer)
  )

export const withoutRefreshToken = ({
  refreshToken: _refreshToken,
  ...current
}: SharedTokenBundle): SharedTokenBundle => current
