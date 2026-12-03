import { apiKey } from "@better-auth/api-key"
import { drizzleAdapter } from "@better-auth/drizzle-adapter"
import type { CloudQueries } from "@codevisor/cloud-db"
import * as schema from "@codevisor/cloud-db/schema"
import { betterAuth } from "better-auth"
import { bearer, deviceAuthorization } from "better-auth/plugins"
import { oneTimeToken } from "better-auth/plugins/one-time-token"
import { eq, inArray } from "drizzle-orm"

import { appleOptions, hasAppleAuth, revokeAppleAuthorization } from "./apple-auth.js"
import { nativeAppleAuth } from "./apple-native.js"
import { emailAuthPlugin, hasEmailAuth } from "./email-auth.js"
import { isDevAuthEnabled, type CloudEnv } from "./env.js"
import { OAUTH_SESSION_JWT_PATH, oauthServerPlugins } from "./oauth-server.js"
import { accountRealtime } from "./realtime.js"

export const MACHINE_CLIENT_ID = "codevisor-machine"

export const SESSION_LIFETIME_SECONDS = 60 * 60 * 24 * 365

export const createAuth = (env: CloudEnv) => {
  const database = drizzleAdapter(env.DB, { provider: "pg", schema })
  const devAuth = isDevAuthEnabled(env)
  const secret =
    env.BETTER_AUTH_SECRET ?? (devAuth ? "codevisor-dev-secret-not-for-production" : undefined)
  if (secret === undefined) {
    throw new Error("BETTER_AUTH_SECRET is required when DEV_AUTH is not enabled")
  }
  return betterAuth({
    baseURL: env.PUBLIC_BASE_URL,
    secret,
    database,
    socialProviders: {
      ...(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET
        ? { github: { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET } }
        : {}),
      ...(hasAppleAuth(env) ? { apple: () => appleOptions(env) } : {})
    },
    trustedOrigins: ["https://appleid.apple.com"],
    account: {
      accountLinking: {
        enabled: true,
        disableImplicitLinking: true,
        allowDifferentEmails: true,
        trustedProviders: ["apple", "github"]
      }
    },
    disabledPaths: ["/unlink-account", "/sign-in/email-otp", OAUTH_SESSION_JWT_PATH],
    user: {
      deleteUser: {
        enabled: true,
        beforeDelete: async (user) => {
          await revokeAppleAuthorization(env, user.id)
          await deleteUserCredentials(env.DB, user.id)
          await accountRealtime(env, user.id).deleteAccount()
        },
        afterDelete: async (user) => {
          await deleteApiKeys(env.DB, user.id)
        }
      }
    },
    emailAndPassword: {
      enabled: hasEmailAuth(env) || devAuth,
      requireEmailVerification: hasEmailAuth(env),
      revokeSessionsOnPasswordReset: true
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: false,
      autoSignInAfterVerification: true
    },
    databaseHooks: {
      session: {
        delete: {
          before: async (session) => {
            await accountRealtime(env, session.userId).revokeSessions([session.id])
          }
        }
      }
    },
    session: { expiresIn: SESSION_LIFETIME_SECONDS, updateAge: 60 * 60 * 24 },
    rateLimit: {
      enabled: !devAuth,
      ...(env.rateLimitStorage === undefined ? {} : { customStorage: env.rateLimitStorage })
    },
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },
    experimental: { joins: true },
    plugins: [
      ...(hasEmailAuth(env) ? [emailAuthPlugin(env)] : []),
      nativeAppleAuth(env),
      bearer(),
      oneTimeToken(),
      deviceAuthorization({
        verificationUri: "/device",
        validateClient: (clientId: string) => clientId === MACHINE_CLIENT_ID,
        interval: devAuth ? "0s" : "5s"
      }),
      apiKey({ enableMetadata: true, rateLimit: { enabled: false } }),
      ...oauthServerPlugins(env)
    ]
  })
}

const deleteUserCredentials = (db: CloudQueries, userId: string): Promise<void> =>
  db.transaction(async (tx) => {
    await deleteApiKeys(tx, userId)
    await tx.delete(schema.deviceCode).where(eq(schema.deviceCode.userId, userId))
    await tx
      .delete(schema.verification)
      .where(inArray(schema.verification.value, sessionTokens(tx, userId)))
  })

const deleteApiKeys = async (db: CloudQueries, userId: string): Promise<void> => {
  await db.delete(schema.apikey).where(eq(schema.apikey.referenceId, userId))
}

const sessionTokens = (db: CloudQueries, userId: string) =>
  db
    .select({ token: schema.session.token })
    .from(schema.session)
    .where(eq(schema.session.userId, userId))
