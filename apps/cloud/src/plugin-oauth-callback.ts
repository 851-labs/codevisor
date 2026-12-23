import { Hono } from "hono"

import type { CloudEnv } from "./env.js"
import { PLUGIN_OAUTH_CALLBACK_PATH, relayOAuthCallback } from "./oauth-relay.js"

export const pluginOAuthCallback = new Hono<{ Bindings: CloudEnv }>()

pluginOAuthCallback.get("/oauth/plugins/github/setup", (c) => {
  c.header("Cache-Control", "no-store")
  c.header("Referrer-Policy", "no-referrer")

  const state = c.req.query("state")
  if (state === undefined) return c.html(githubSettingsPage)
  const installation = githubInstallState.exec(state)?.groups
  const oauthState = installation?.["state"]
  const challenge = installation?.["challenge"]
  if (!oauthState || !challenge) return c.html(unknownSignInPage, 400)
  const clientId = c.env.GITHUB_PLUGIN_CLIENT_ID
  if (!clientId) return c.text("GitHub sign-in is unavailable.", 503)

  const authorize = new URL("https://github.com/login/oauth/authorize")
  authorize.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: new URL(PLUGIN_OAUTH_CALLBACK_PATH, c.env.PUBLIC_BASE_URL).href,
    response_type: "code",
    state: oauthState,
    code_challenge: challenge,
    code_challenge_method: "S256"
  }).toString()
  return c.redirect(authorize.href, 302)
})

pluginOAuthCallback.get(PLUGIN_OAUTH_CALLBACK_PATH, async (c) => {
  const relayed = await relayOAuthCallback(c)
  if (relayed !== undefined) return relayed

  const query = new URL(c.req.url).searchParams
  const scheme = appSchemeOf(query.get("state"))
  if (scheme === undefined) return c.html(unknownSignInPage, 400)

  c.header("Cache-Control", "no-store")
  c.header("Referrer-Policy", "no-referrer")
  return c.redirect(`${scheme}://${appCallbackHost}?${forwardedQuery(query).toString()}`, 302)
})

const appSchemeOf = (state: string | null): string | undefined =>
  statePattern.exec(state ?? "")?.groups?.["scheme"]

const forwardedQuery = (query: URLSearchParams): URLSearchParams =>
  new URLSearchParams(
    forwardedParams.flatMap((name) => {
      const value = query.get(name)
      return value === null ? [] : [[name, value]]
    })
  )

const statePattern = /^[\w-]{16,64}\.(?<scheme>codevisor(?:-dev(?:-[0-9a-f]{10})?)?)\.[\w-]{8,64}$/

const githubInstallState =
  /^(?<state>[\w-]{32}\.(?:cloud|codevisor(?:-dev(?:-[0-9a-f]{10})?)?)\.[\w-]{16})\.(?<challenge>[\w-]{43})$/

const githubSettingsPage =
  "<!doctype html><title>Codevisor Agent</title><p>Return to Codevisor to use GitHub. If your organization requires approval, repository access starts after approval.</p>"

const appCallbackHost = "plugin-oauth"

const forwardedParams = ["state", "code", "error", "error_description"]

const unknownSignInPage =
  "<!doctype html><title>Codevisor</title><p>This sign-in link didn't come from Codevisor. Start the sign-in again from the Codevisor app.</p>"
