import { CLOUD_PROTOCOL_VERSION } from "@codevisor/api"
import { isMachineIcon, relayMap, type MachineUpdate } from "@codevisor/cloud-realtime"
import { Hono } from "hono"

import { hasAppleAuth } from "./apple-auth.js"
import { createAuth } from "./auth.js"
import { brandRoutes } from "./brand-routes.js"
import { chatCommandRoutes } from "./chats/chat-command-routes.js"
import { chatPromptRoutes } from "./chats/chat-prompt-routes.js"
import { chatReadRoutes } from "./chats/chat-read-routes.js"
import { chatRoutes } from "./chats/chat-routes.js"
import { eventRoutes } from "./chats/events/event-routes.js"
import { machineSessionRoutes } from "./chats/machine-session-routes.js"
import { connectedAgentRoutes } from "./connected-agent-routes.js"
import { credentialRoutes } from "./credential-routes.js"
import { EDGE_TRUSTED_HEADER, EDGE_VIA_HEADER } from "./edge-trust.js"
import { hasEmailAuth } from "./email-auth.js"
import { advertisedEndpoints } from "./endpoints.js"
import { DEV_USER, isDevAuthEnabled, type CloudEnv } from "./env.js"
import { githubPersonalUninstall } from "./github-personal-uninstall.js"
import { inboxRoutes } from "./inbox-routes.js"
import { iosReleases } from "./ios-releases.js"
import { machineInviteRoutes } from "./machine-invites.js"
import { verifyMachineKey } from "./machine-keys.js"
import { removeMachine } from "./machine-removal.js"
import { oauthClientRoutes } from "./oauth-clients.js"
import { oauthRelayRoutes } from "./oauth-relay.js"
import { oauthServerRoutes } from "./oauth-server-routes.js"
import { attemptQuery, connectAccount, nativeHandoff, nativeScheme } from "./pages/account.js"
import { loginURL, validAuthRedirect } from "./pages/auth-navigation.js"
import { loginPage } from "./pages/login.js"
import { devLoginPage, devicePage, homePage } from "./pages/pages.js"
import { pluginCatalog } from "./plugin-catalog.js"
import { pluginModeration } from "./plugin-moderation.js"
import { pluginOAuthCallback } from "./plugin-oauth-callback.js"
import { realtimeTickets } from "./realtime-tickets.js"
import { accountRealtime } from "./realtime.js"
import { roleRoutes } from "./role-routes.js"
import { sandboxAgentRoutes } from "./sandboxes/agent-routes.js"
import { archivePartRoutes } from "./sandboxes/archive-part-routes.js"
import { sandboxArchiveRoutes } from "./sandboxes/archive-routes.js"
import { sandboxEnvironmentRoutes } from "./sandboxes/environment-routes.js"
import { runnerFiles } from "./sandboxes/runner-files.js"
import { runnerGitRoutes } from "./sandboxes/runner-git.js"
import { runnerPluginSetupRoutes } from "./sandboxes/runner-plugins-setup.js"
import { runnerSkillRoutes } from "./sandboxes/runner-skills.js"
import { sandboxRoutes } from "./sandboxes/sandbox-routes.js"
import { sandboxSettingsRoutes } from "./sandboxes/settings-routes.js"
import { sandboxTokenRoutes } from "./sandboxes/token-routes.js"
import { CLOUD_VERSION } from "./version.js"
import { webhookReceiverDocument } from "./webhook-receivers.js"

type HonoEnv = { Bindings: CloudEnv }

const sessionUserId = async (env: CloudEnv, headers: Headers): Promise<string | undefined> => {
  const session = await createAuth(env).api.getSession({ headers })
  return session?.user.id
}

export const cloudApp = new Hono<HonoEnv>()
const app = cloudApp
app.route("/", brandRoutes)
app.route("/", pluginModeration)
app.route("/", pluginCatalog)
app.route("/", credentialRoutes)
app.route("/", realtimeTickets)
app.route("/", machineInviteRoutes)
app.route("/", inboxRoutes)
app.route("/", iosReleases)
app.route("/", pluginOAuthCallback)
app.route("/", githubPersonalUninstall)
app.route("/", oauthClientRoutes)
app.route("/", oauthRelayRoutes)
app.route("/", oauthServerRoutes)
app.route("/", connectedAgentRoutes)
app.route("/", roleRoutes)
app.route("/", sandboxSettingsRoutes)
app.route("/", sandboxEnvironmentRoutes)
app.route("/", runnerPluginSetupRoutes)
app.route("/", sandboxRoutes)
app.route("/", sandboxAgentRoutes)
app.route("/", sandboxArchiveRoutes)
app.route("/", archivePartRoutes)
app.route("/", runnerFiles)
app.route("/", runnerGitRoutes)
app.route("/", runnerSkillRoutes)
app.route("/", sandboxTokenRoutes)
app.route("/", chatRoutes)
app.route("/", eventRoutes)
app.route("/", machineSessionRoutes)
app.route("/", chatReadRoutes)
app.route("/", chatPromptRoutes)
app.route("/", chatCommandRoutes)

app.get("/.well-known/codevisor", (c) => {
  const endpoints = advertisedEndpoints(c.env)
  return c.json({
    service: "codevisor-cloud",
    instance: c.env.INSTANCE_NAME,
    version: CLOUD_VERSION,
    protocols: [CLOUD_PROTOCOL_VERSION],
    relays: relayMap(c.env),
    authProviders: [
      ...(c.env.GITHUB_CLIENT_ID && c.env.GITHUB_CLIENT_SECRET ? ["github"] : []),
      ...(hasAppleAuth(c.env) ? ["apple"] : []),
      ...(hasEmailAuth(c.env) ? ["email"] : []),
      ...(isDevAuthEnabled(c.env) ? ["dev"] : [])
    ],
    ...(endpoints === undefined ? {} : { endpoints })
  })
})

app.get("/health", (c) =>
  c.json({ ok: true, service: "cloud", runtime: c.env.CLOUD_RUNTIME ?? "worker" })
)

app.get("/health/edge", (c) =>
  c.json(
    {
      edge: c.req.header(EDGE_TRUSTED_HEADER) === "1",
      via: c.req.header(EDGE_VIA_HEADER) ?? "none",
      client: c.req.header("cf-connecting-ip") ?? null
    },
    200,
    { "cache-control": "no-store" }
  )
)

app.get("/.well-known/mcp-webhook-receiver.json", (c) =>
  c.json(webhookReceiverDocument, 200, { "cache-control": "public, max-age=3600" })
)

app.get("/.well-known/apple-app-site-association", (c) => {
  const { APPLE_TEAM_ID: teamId, APPLE_NATIVE_CLIENT_ID: bundleId } = c.env
  if (!teamId || !bundleId) return c.notFound()
  return c.json(
    {
      applinks: {
        details: [{ appIDs: [`${teamId}.${bundleId}`], components: [{ "/": "/device" }] }]
      }
    },
    200,
    { "cache-control": "public, max-age=3600" }
  )
})

app.on(["GET", "POST"], "/api/auth/*", (c) => createAuth(c.env).handler(c.req.raw))

app.post("/dev/login", async (c) => {
  if (!isDevAuthEnabled(c.env)) return c.notFound()
  const auth = createAuth({ ...c.env, RESEND_API_KEY: "" })
  await auth.api.signUpEmail({ body: { ...DEV_USER } }).catch(() => undefined)
  const { headers, response } = await auth.api.signInEmail({
    body: { email: DEV_USER.email, password: DEV_USER.password },
    returnHeaders: true
  })
  const token = headers.get("set-auth-token") ?? response.token
  const out = c.json({ token, user: { email: DEV_USER.email } })
  for (const cookie of headers.getSetCookie()) out.headers.append("set-cookie", cookie)
  return out
})

app.get("/login/:provider", async (c) => {
  const provider = c.req.param("provider")
  if (provider !== "github" && provider !== "apple") return c.notFound()
  const redirect = c.req.query("redirect") ?? "/auth/handoff"
  if (!validAuthRedirect(redirect)) {
    return c.json({ error: "invalid redirect" }, 400)
  }
  const target = new URL(redirect, c.env.PUBLIC_BASE_URL).searchParams
  const scheme = nativeScheme(target.get("app") ?? undefined)
  const suffix = attemptQuery(target.get("attempt") ?? undefined)
  if (scheme && suffix === undefined) return c.body(null, 400)
  const errorCallbackURL = scheme
    ? `/auth/handoff?app=${scheme}${suffix}&error=sign_in_failed`
    : `${loginURL(redirect)}&error=sign_in_failed`
  if (
    provider === "apple"
      ? !hasAppleAuth(c.env)
      : !c.env.GITHUB_CLIENT_ID || !c.env.GITHUB_CLIENT_SECRET
  ) {
    return c.redirect(scheme ? errorCallbackURL : `/login?redirect=${encodeURIComponent(redirect)}`)
  }
  const auth = createAuth(c.env)
  const { headers, response } = await auth.api.signInSocial({
    body: { provider, callbackURL: redirect, errorCallbackURL },
    headers: c.req.raw.headers,
    returnHeaders: true
  })
  if (response.url === undefined) {
    return c.redirect(scheme ? errorCallbackURL : `/login?redirect=${encodeURIComponent(redirect)}`)
  }
  const out = c.redirect(response.url)
  for (const cookie of headers.getSetCookie()) out.headers.append("set-cookie", cookie)
  return out
})

app.get("/auth/connect/:provider", connectAccount)
app.get("/account", nativeHandoff)
app.get("/auth/error", nativeHandoff)

app.get("/api/machines", async (c) => {
  const userId = await sessionUserId(c.env, c.req.raw.headers)
  if (userId === undefined) return c.json({ error: "unauthorized" }, 401)
  return c.json({ machines: await accountRealtime(c.env, userId, c.req.raw).listMachines() })
})

const machineName = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined
  const name = value.trim()
  return name.length === 0 || name.length > 120 ? undefined : name
}

const parseMachineUpdate = (body: unknown): MachineUpdate | undefined => {
  if (typeof body !== "object" || body === null) return undefined
  const fields = body as { name?: unknown; icon?: unknown }
  const name = fields.name === undefined ? undefined : machineName(fields.name)
  if (fields.name !== undefined && name === undefined) return undefined
  if (fields.icon !== undefined && !isMachineIcon(fields.icon)) return undefined
  if (name === undefined && fields.icon === undefined) return undefined
  return {
    ...(name === undefined ? {} : { name }),
    ...(fields.icon === undefined ? {} : { icon: fields.icon })
  }
}

app.patch("/api/machines/:deviceId", async (c) => {
  const userId = await sessionUserId(c.env, c.req.raw.headers)
  if (userId === undefined) return c.json({ error: "unauthorized" }, 401)
  const update = parseMachineUpdate(await c.req.json<unknown>().catch(() => undefined))
  if (update === undefined) return c.json({ error: "invalid machine update" }, 400)
  const updated = await accountRealtime(c.env, userId, c.req.raw).updateMachine(
    c.req.param("deviceId"),
    update
  )
  return updated ? c.json({ ok: true }) : c.json({ error: "unknown machine" }, 404)
})

app.post("/api/machines/:deviceId/rename", async (c) => {
  const userId = await sessionUserId(c.env, c.req.raw.headers)
  if (userId === undefined) return c.json({ error: "unauthorized" }, 401)
  const body = await c.req.json<{ name?: unknown }>().catch(() => ({ name: undefined }))
  const name = machineName(body.name)
  if (name === undefined) return c.json({ error: "invalid name" }, 400)
  const renamed = await accountRealtime(c.env, userId, c.req.raw).updateMachine(
    c.req.param("deviceId"),
    { name }
  )
  return renamed ? c.json({ ok: true }) : c.json({ error: "unknown machine" }, 404)
})

app.delete("/api/machines/:deviceId", async (c) => {
  const userId = await sessionUserId(c.env, c.req.raw.headers)
  if (userId === undefined) return c.json({ error: "unauthorized" }, 401)
  const removed = await removeMachine(c.env, userId, c.req.param("deviceId"), c.req.raw)
  return removed ? c.json({ ok: true }) : c.json({ error: "unknown machine" }, 404)
})

app.delete("/api/machine/self", async (c) => {
  const machine = await verifyMachineKey(c.env, c.req.header("x-api-key"))
  if (machine === undefined) return c.json({ error: "invalid machine credential" }, 401)
  await removeMachine(c.env, machine.userId, machine.deviceId, c.req.raw)
  return c.json({ ok: true })
})

app.delete("/api/machine/peers/:deviceId", async (c) => {
  const machine = await verifyMachineKey(c.env, c.req.header("x-api-key"))
  if (machine === undefined) return c.json({ error: "invalid machine credential" }, 401)
  const target = c.req.param("deviceId")
  if (target === machine.deviceId) {
    return c.json({ error: "use DELETE /api/machine/self to remove this machine" }, 400)
  }
  const removed = await removeMachine(c.env, machine.userId, target, c.req.raw)
  return removed ? c.json({ ok: true }) : c.json({ error: "unknown machine" }, 404)
})

app.get("/api/machine/credential", async (c) => {
  const key = c.req.header("x-api-key")
  if (key === undefined) return c.json({ error: "missing x-api-key" }, 401)
  const machine = await verifyMachineKey(c.env, key)
  return machine === undefined ? c.json({ error: "invalid credential" }, 401) : c.json({ ok: true })
})

app.get("/", (c) => homePage(c))
app.get("/login", (c) => loginPage(c))
app.get("/dev-login", (c) => devLoginPage(c))
app.get("/device", async (c) => devicePage(c))
app.get("/auth/handoff", nativeHandoff)
