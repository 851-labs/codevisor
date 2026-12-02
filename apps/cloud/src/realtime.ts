import {
  DEV_REALTIME_SIGNING_KEY,
  hubLocationHint,
  RealtimeClient,
  publicKeysOf,
  realtimeSigner,
  realtimeVerifier,
  type HubLocationHint,
  type RealtimeAccount,
  type RealtimeSigner,
  type RealtimeVerifier,
  type RealtimeTransport,
  type RequestGeo
} from "@codevisor/cloud-realtime"

import { isDevAuthEnabled, type CloudBindings, type CloudEnv } from "./env.js"

export const cloudRealtimeSigner = (env: CloudBindings): RealtimeSigner => {
  const signer = () => signerFor(signingKey(env))
  return {
    signConnectTicket: (ticket) => signer().signConnectTicket(ticket),
    internalToken: () => signer().internalToken(),
    opsToken: (token) => signer().opsToken(token)
  }
}

export const realtimeClient = (
  env: CloudBindings,
  signer: RealtimeSigner,
  transport: RealtimeTransport
): RealtimeClient =>
  new RealtimeClient({
    baseUrl: env.REALTIME_URL ?? env.PUBLIC_BASE_URL,
    transport,
    token: signer.internalToken
  })

export const opsVerifier = (env: CloudBindings): RealtimeVerifier =>
  realtimeVerifier(publicKeysOf(signingKey(env)))

export const accountRealtime = (
  env: Pick<CloudEnv, "realtime">,
  userId: string,
  request?: Request
): RealtimeAccount => env.realtime.account(userId, requestLocationHint(request))

export const requestLocationHint = (request: Request | undefined): HubLocationHint | undefined =>
  request === undefined ? undefined : hubLocationHint(requestGeo(request))

const signers = new Map<string, RealtimeSigner>()

const signerFor = (key: string): RealtimeSigner => {
  const cached = signers.get(key)
  if (cached !== undefined) return cached

  const signer = realtimeSigner(key)
  signers.set(key, signer)
  return signer
}

const signingKey = (env: CloudBindings): string => {
  if (env.REALTIME_SIGNING_KEY) return env.REALTIME_SIGNING_KEY
  if (isDevAuthEnabled(env)) return DEV_REALTIME_SIGNING_KEY
  throw new Error("REALTIME_SIGNING_KEY is required when DEV_AUTH is not enabled")
}

const requestGeo = (request: Request): RequestGeo => {
  const cf = (request as Request & { cf?: RequestGeo }).cf
  if (cf !== undefined) return cf
  return {
    continent: request.headers.get("cf-ipcontinent") ?? undefined,
    latitude: request.headers.get("cf-iplatitude") ?? undefined,
    longitude: request.headers.get("cf-iplongitude") ?? undefined
  }
}
