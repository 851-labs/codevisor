import { toBase64Url } from "@codevisor/cloud-crypto"
import type { CloudQueries } from "@codevisor/cloud-db"
import { oauthFlow } from "@codevisor/cloud-db/schema"
import type { OAuthCallbackItem } from "@codevisor/cloud-realtime"
import { and, eq, gt, lte } from "drizzle-orm"
import { type Context, Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"

import type { CloudEnv } from "./env.js"
import { requireMachine, type AuthenticatedMachine } from "./machine-auth.js"
import { nativeScheme } from "./pages/account.js"
import {
  alreadySignedInPage,
  oauthCallbackPage,
  type OAuthPageOptions
} from "./pages/oauth-callback.js"
import { accountRealtime } from "./realtime.js"

export const OAUTH_FLOW_TTL_MS = 15 * 60 * 1000
export const OAUTH_CALLBACK_PATH = "/oauth/callback"
export const PLUGIN_OAUTH_CALLBACK_PATH = "/oauth/plugins/callback"
export const OAUTH_SIGNED_IN_PATH = "/oauth/signed-in"

export const oauthRelayRoutes = new Hono<{ Bindings: CloudEnv }>()

oauthRelayRoutes.post(
  "/api/machine/oauth-flows",
  bodyLimit({ maxSize: 8_192 }),
  requireMachine,
  async (c) => {
    const body = FlowBody.safeParse(await c.req.json<unknown>().catch(() => undefined))
    if (!body.success) return c.json({ error: "invalid oauth flow" }, 400)

    const redirectUri = servedRedirect(c.env.PUBLIC_BASE_URL, body.data.redirectUris)
    if (redirectUri === undefined) {
      return c.json({ error: "none of these redirect URIs reach this Cloud" }, 422)
    }
    const expiresAt = Date.now() + OAUTH_FLOW_TTL_MS
    const flow = registeredFlow(body.data, expiresAt)
    if (!(await registerFlow(c.env.DB, c.var.machine, flow))) {
      return c.json({ error: "flow id already in use" }, 409)
    }
    return c.json({ redirectUri, expiresAt: new Date(expiresAt).toISOString() })
  }
)

oauthRelayRoutes.get(OAUTH_CALLBACK_PATH, async (c) => {
  const relayed = await relayOAuthCallback(c)
  return relayed ?? oauthCallbackPage(c, { outcome: "expired" })
})

oauthRelayRoutes.get(OAUTH_SIGNED_IN_PATH, (c) =>
  alreadySignedInPage(c, nativeScheme(c.req.query("app")))
)

export const relayOAuthCallback = async (
  c: Context<{ Bindings: CloudEnv }>
): Promise<Response | undefined> => {
  const callback = callbackOf(new URL(c.req.url).searchParams)
  if (callback === undefined) return undefined

  const flow = await claimFlow(c.env.DB, await flowIdOf(callback.state), Date.now())
  if (flow === undefined) return undefined

  const realtime = accountRealtime(c.env, flow.userId, c.req.raw)
  const delivery = await realtime.deliverOAuthCallback(flow.deviceId, callback)
  return oauthCallbackPage(c, delivery, pageOptions(flow, callback))
}

export const flowIdOf = async (state: string): Promise<string> =>
  toBase64Url(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(state)))
  )

interface RegisteredFlow {
  readonly flowId: string
  readonly app: string | null
  readonly opensApp: boolean
  readonly expiresAt: number
}

interface FlowOwnerRow {
  readonly userId: string
  readonly deviceId: string
  readonly app: string | null
  readonly opensApp: boolean
}

const FlowBody = z.object({
  flowId: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  app: z.string().max(40).optional(),
  opensApp: z.boolean().optional(),
  redirectUris: z.array(z.string().max(2_048)).max(10).optional()
})

const servedRedirect = (
  publicBaseUrl: string,
  candidates: ReadonlyArray<string> | undefined
): string | undefined => {
  const served = [OAUTH_CALLBACK_PATH, PLUGIN_OAUTH_CALLBACK_PATH].map(
    (path) => `${publicBaseUrl}${path}`
  )
  if (candidates === undefined) return served[0]

  return candidates.find((candidate) => served.includes(candidate))
}

const registeredFlow = (body: z.infer<typeof FlowBody>, expiresAt: number): RegisteredFlow => {
  const app = nativeScheme(body.app) ?? null
  return { flowId: body.flowId, app, opensApp: app !== null && body.opensApp === true, expiresAt }
}

const pageOptions = (flow: FlowOwnerRow, callback: OAuthCallbackItem): OAuthPageOptions => ({
  ...(flow.app === null ? {} : { app: flow.app, opensApp: flow.opensApp }),
  ...(callback.error === undefined ? {} : { error: callback.error })
})

const callbackParams = ["code", "iss", "error"] as const

const maxStateLength = 1_024

const callbackOf = (query: URLSearchParams): OAuthCallbackItem | undefined => {
  const state = query.get("state")
  if (state === null || state === "" || state.length > maxStateLength) return undefined

  return {
    state,
    ...Object.fromEntries(callbackParams.flatMap((name) => presentParam(query, name)))
  }
}

const presentParam = (query: URLSearchParams, name: string): Array<[string, string]> => {
  const value = query.get(name)
  return value === null ? [] : [[name, value]]
}

const registerFlow = (
  db: CloudQueries,
  machine: AuthenticatedMachine,
  flow: RegisteredFlow
): Promise<boolean> =>
  db.transaction(async (tx) => {
    await tx
      .delete(oauthFlow)
      .where(and(eq(oauthFlow.userId, machine.userId), lte(oauthFlow.expiresAt, Date.now())))
    const inserted = await tx
      .insert(oauthFlow)
      .values({ ...flow, userId: machine.userId, deviceId: machine.deviceId })
      .onConflictDoNothing({ target: oauthFlow.flowId })
      .returning({ flowId: oauthFlow.flowId })
    return inserted.length > 0
  })

const claimFlow = async (
  db: CloudQueries,
  flowId: string,
  now: number
): Promise<FlowOwnerRow | undefined> => {
  const [flow] = await db
    .delete(oauthFlow)
    .where(and(eq(oauthFlow.flowId, flowId), gt(oauthFlow.expiresAt, now)))
    .returning({
      userId: oauthFlow.userId,
      deviceId: oauthFlow.deviceId,
      app: oauthFlow.app,
      opensApp: oauthFlow.opensApp
    })
  return flow
}
