import { account, user } from "@codevisor/cloud-db/schema"
import type { AppleOptions } from "better-auth/social-providers"
import { and, eq } from "drizzle-orm"
import {
  createRemoteJWKSet,
  decodeJwt,
  importPKCS8,
  jwtVerify,
  SignJWT,
  type JWTPayload
} from "jose"
import { z } from "zod"

import type { CloudBindings, CloudEnv } from "./env.js"

const issuer = "https://appleid.apple.com"
const appleKeys = createRemoteJWKSet(new URL(`${issuer}/auth/keys`))
const appleTokens = z.object({
  id_token: z.string().exactOptional(),
  access_token: z.string().exactOptional(),
  refresh_token: z.string().exactOptional()
})

export const hasAppleAuth = (env: CloudBindings): boolean =>
  Boolean(env.APPLE_CLIENT_ID && env.APPLE_TEAM_ID && env.APPLE_KEY_ID && env.APPLE_PRIVATE_KEY)

export const appleClientSecret = async (
  env: CloudBindings,
  clientId = env.APPLE_CLIENT_ID!
): Promise<string> => {
  if (!hasAppleAuth(env)) throw new Error("Sign in with Apple is not configured")
  const key = await importPKCS8(env.APPLE_PRIVATE_KEY!, "ES256")
  return new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: env.APPLE_KEY_ID! })
    .setIssuer(env.APPLE_TEAM_ID!)
    .setSubject(clientId)
    .setAudience(issuer)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(key)
}

export const appleOptions = async (env: CloudEnv): Promise<AppleOptions> => ({
  clientId: env.APPLE_CLIENT_ID!,
  clientSecret: await appleClientSecret(env),
  disableIdTokenSignIn: true,
  getUserInfo: async (tokens) => {
    if (!tokens.idToken) return null
    const verified = await jwtVerify(tokens.idToken, appleKeys, {
      issuer,
      audience: env.APPLE_CLIENT_ID!,
      algorithms: ["RS256"],
      requiredClaims: ["sub", "iat", "exp"],
      maxTokenAge: "10m"
    }).catch(() => null)
    if (!verified) return null
    const { payload } = verified
    if (typeof payload.sub !== "string" || !payload.sub) return null
    return appleUserInfo(
      env,
      payload,
      (tokens as typeof tokens & { user?: { name?: { firstName?: unknown; lastName?: unknown } } })
        .user?.name
    )
  }
})

export const appleUserInfo = async (
  env: CloudEnv,
  payload: JWTPayload,
  suppliedName?: { firstName?: unknown; lastName?: unknown }
) => {
  if (typeof payload.sub !== "string" || !payload.sub) return null
  const existing = await appleAccountUser(env, payload)
  const email = typeof payload.email === "string" ? payload.email : existing?.email
  if (!email) return null
  const name = [suppliedName?.firstName, suppliedName?.lastName]
    .filter((part): part is string => typeof part === "string")
    .join(" ")
    .trim()
    .slice(0, 200)
  return {
    user: {
      id: payload.sub,
      email,
      emailVerified:
        payload.email === undefined
          ? existing?.emailVerified === true
          : payload.email_verified === true || payload.email_verified === "true",
      name: existing?.name || name || "Codevisor User"
    },
    data: payload
  }
}

export const exchangeNativeAppleCode = async (env: CloudEnv, code: string, nonce: string) => {
  const clientId = env.APPLE_NATIVE_CLIENT_ID!
  const response = await fetch(`${issuer}/auth/token`, {
    method: "POST",
    signal: AbortSignal.timeout(10_000),
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: await appleClientSecret(env, clientId),
      grant_type: "authorization_code",
      code
    })
  })
  if (!response.ok) throw new Error("Apple could not verify this sign-in. Please try again.")
  const parsed = appleTokens.safeParse(await response.json())
  const tokens = parsed.success ? parsed.data : undefined
  if (!tokens?.id_token || !tokens.refresh_token)
    throw new Error("Apple did not complete sign-in. Please try again.")
  const { payload } = await jwtVerify(tokens.id_token, appleKeys, {
    issuer,
    audience: clientId,
    algorithms: ["RS256"],
    requiredClaims: ["sub", "iat", "exp", "nonce"],
    maxTokenAge: "10m"
  })
  if (payload.nonce !== nonce)
    throw new Error("This Apple sign-in request has expired. Please try again.")
  return { tokens, payload }
}

export const revokeAppleAuthorization = async (env: CloudEnv, userId: string): Promise<void> => {
  for (const tokens of await appleAccountTokens(env, userId)) {
    const token = tokens.refreshToken ?? tokens.accessToken
    if (!token) throw new Error("Sign in with Apple again before deleting your account")
    const clientId = tokens.idToken ? decodeJwt(tokens.idToken).aud : env.APPLE_CLIENT_ID
    if (
      typeof clientId !== "string" ||
      ![env.APPLE_CLIENT_ID, env.APPLE_NATIVE_CLIENT_ID].includes(clientId)
    ) {
      throw new Error("Sign in with Apple again before deleting your account")
    }
    const response = await fetch(`${issuer}/auth/revoke`, {
      method: "POST",
      signal: AbortSignal.timeout(10_000),
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: await appleClientSecret(env, clientId),
        token,
        token_type_hint: tokens.refreshToken ? "refresh_token" : "access_token"
      })
    })
    if (!response.ok) throw new Error("Apple authorization could not be revoked. Please try again.")
    await response.body?.cancel()
  }
}

const appleAccountUser = async (env: CloudEnv, payload: JWTPayload) => {
  const [row] = await env.DB.select({
    email: user.email,
    name: user.name,
    emailVerified: user.emailVerified
  })
    .from(account)
    .innerJoin(user, eq(user.id, account.userId))
    .where(and(eq(account.providerId, "apple"), eq(account.accountId, String(payload.sub))))
    .limit(1)
  return row
}

const appleAccountTokens = (env: CloudEnv, userId: string) =>
  env.DB.select({
    refreshToken: account.refreshToken,
    accessToken: account.accessToken,
    idToken: account.idToken
  })
    .from(account)
    .where(and(eq(account.userId, userId), eq(account.providerId, "apple")))
