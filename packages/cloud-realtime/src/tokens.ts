import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  importJWK,
  jwtVerify,
  SignJWT,
  type JWK
} from "jose"
import { z } from "zod"

export type ConnectKind = "app" | "machine"

export interface ConnectTicket {
  readonly userId: string
  readonly kind: ConnectKind
  readonly deviceId?: string
  readonly sessionId?: string
  readonly issuedAtMs: number
  readonly expiresAtMs: number
}

export type OpsPurpose = "secret-transfer" | "secret-check"

export interface OpsToken {
  readonly purpose: OpsPurpose
  readonly id: string
  readonly receiverKey?: string
}

export interface RealtimeSigner {
  readonly signConnectTicket: (ticket: ConnectTicket) => Promise<string>
  readonly internalToken: () => Promise<string>
  readonly opsToken: (token: OpsToken) => Promise<string>
}

export interface RealtimeVerifier {
  readonly verifyConnectTicket: (token: string) => Promise<ConnectTicket | undefined>
  readonly verifyInternalToken: (token: string) => Promise<boolean>
  readonly verifyOpsToken: (token: string, purpose: OpsPurpose) => Promise<OpsToken | undefined>
}

export const OPS_TOKEN_LIFETIME_MS = 5 * 60 * 1000

export const CONNECT_TICKET_LIFETIME_MS = 60 * 60 * 1000

export const realtimeSigner = (privateKeyJwk: string): RealtimeSigner => {
  const jwk = signingJwk(privateKeyJwk)
  const key = importJWK(jwk, algorithm)
  const cachedInternal = internalTokenCache()
  return {
    signConnectTicket: async (ticket) =>
      new SignJWT(ticketClaims(ticket))
        .setProtectedHeader({ alg: algorithm, kid: jwk.kid })
        .setIssuer(issuer)
        .setAudience(ticketAudience)
        .setSubject(ticket.userId)
        .setIssuedAt(Math.floor(ticket.issuedAtMs / millisecondsPerSecond))
        .setExpirationTime(Math.floor(ticket.expiresAtMs / millisecondsPerSecond))
        .sign(await key),
    internalToken: () =>
      cachedInternal(async (now) =>
        new SignJWT({})
          .setProtectedHeader({ alg: algorithm, kid: jwk.kid })
          .setIssuer(issuer)
          .setAudience(internalAudience)
          .setIssuedAt(Math.floor(now / millisecondsPerSecond))
          .setExpirationTime(Math.floor((now + internalTokenLifetimeMs) / millisecondsPerSecond))
          .sign(await key)
      ),
    opsToken: async (token) => {
      const now = Date.now()
      return new SignJWT({
        prp: token.purpose,
        ...(token.receiverKey === undefined ? {} : { rpk: token.receiverKey })
      })
        .setProtectedHeader({ alg: algorithm, kid: jwk.kid })
        .setIssuer(issuer)
        .setAudience(opsAudience)
        .setJti(token.id)
        .setIssuedAt(Math.floor(now / millisecondsPerSecond))
        .setExpirationTime(Math.floor((now + OPS_TOKEN_LIFETIME_MS) / millisecondsPerSecond))
        .sign(await key)
    }
  }
}

export const realtimeVerifier = (publicKeysJson: string): RealtimeVerifier => {
  const keys = createLocalJWKSet({ keys: publicJwks(publicKeysJson) })
  const verified = async (token: string, audience: string) =>
    jwtVerify(token, keys, { issuer, audience, algorithms: [algorithm] }).catch(() => undefined)
  return {
    verifyConnectTicket: async (token) => {
      const result = await verified(token, ticketAudience)
      return result === undefined ? undefined : connectTicketOf(result.payload)
    },
    verifyInternalToken: async (token) => (await verified(token, internalAudience)) !== undefined,
    verifyOpsToken: async (token, purpose) => {
      const result = await verified(token, opsAudience)
      return result === undefined ? undefined : opsTokenOf(result.payload, purpose)
    }
  }
}

export const publicKeysOf = (privateKeyJwk: string): string => {
  const { d: _private, ...publicJwk } = signingJwk(privateKeyJwk)
  return JSON.stringify([publicJwk])
}

export const generateSigningKey = async (kid: string): Promise<string> => {
  const pair = await generateKeyPair(algorithm, { crv: "Ed25519", extractable: true })
  const jwk = await exportJWK(pair.privateKey)
  return JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, d: jwk.d, kid })
}

const algorithm = "EdDSA"
const issuer = "codevisor-cloud"
const ticketAudience = "codevisor-realtime/connect"
const internalAudience = "codevisor-realtime/internal"
const opsAudience = "codevisor-cloud/ops"
const millisecondsPerSecond = 1_000
const internalTokenLifetimeMs = 5 * 60 * 1000
const internalTokenReuseMs = 60 * 1000

const SigningJwk = z.object({
  kty: z.literal("OKP"),
  crv: z.literal("Ed25519"),
  x: z.string(),
  d: z.string(),
  kid: z.string().min(1)
})

const PublicJwk = z.object({
  kty: z.literal("OKP"),
  crv: z.literal("Ed25519"),
  x: z.string(),
  kid: z.string().min(1)
})

const TicketClaims = z.object({
  sub: z.string().min(1),
  knd: z.enum(["app", "machine"]),
  did: z.string().optional(),
  sid: z.string().optional(),
  iat_ms: z.number().int(),
  exp: z.number().int()
})

const signingJwk = (privateKeyJwk: string): z.infer<typeof SigningJwk> & JWK =>
  SigningJwk.parse(JSON.parse(privateKeyJwk))

const publicJwks = (publicKeysJson: string): JWK[] => {
  const parsed: unknown = JSON.parse(publicKeysJson)
  return z.array(PublicJwk).parse(Array.isArray(parsed) ? parsed : [parsed])
}

const ticketClaims = (ticket: ConnectTicket) => ({
  knd: ticket.kind,
  ...(ticket.deviceId === undefined ? {} : { did: ticket.deviceId }),
  ...(ticket.sessionId === undefined ? {} : { sid: ticket.sessionId }),
  iat_ms: ticket.issuedAtMs
})

const connectTicketOf = (payload: unknown): ConnectTicket | undefined => {
  const claims = TicketClaims.safeParse(payload)
  if (!claims.success) return undefined

  const { sub, knd, did, sid, iat_ms, exp } = claims.data
  return {
    userId: sub,
    kind: knd,
    ...(did === undefined ? {} : { deviceId: did }),
    ...(sid === undefined ? {} : { sessionId: sid }),
    issuedAtMs: iat_ms,
    expiresAtMs: exp * millisecondsPerSecond
  }
}

const OpsClaims = z.object({
  prp: z.enum(["secret-transfer", "secret-check"]),
  jti: z.string().min(16),
  rpk: z.string().optional()
})

const opsTokenOf = (payload: unknown, purpose: OpsPurpose): OpsToken | undefined => {
  const claims = OpsClaims.safeParse(payload)
  if (!claims.success || claims.data.prp !== purpose) return undefined

  const { jti, rpk } = claims.data
  return { purpose, id: jti, ...(rpk === undefined ? {} : { receiverKey: rpk }) }
}

const internalTokenCache = () => {
  let cached: { token: Promise<string>; signedAt: number } | undefined
  return (sign: (now: number) => Promise<string>): Promise<string> => {
    const now = Date.now()
    if (cached !== undefined && now - cached.signedAt < internalTokenReuseMs) return cached.token

    const token = sign(now)
    cached = { token, signedAt: now }
    token.catch(() => (cached = undefined))
    return token
  }
}
