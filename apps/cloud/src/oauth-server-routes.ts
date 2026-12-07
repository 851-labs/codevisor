import { oauthProviderAuthServerMetadata } from "@better-auth/oauth-provider"
import { oauthClient } from "@codevisor/cloud-db/schema"
import { CODEVISOR_LINKS } from "@codevisor/cloud-realtime"
import { eq } from "drizzle-orm"
import { type Context, Hono } from "hono"

import { createAuth } from "./auth.js"
import type { CloudEnv } from "./env.js"
import { hostedMcpOpenTo, type HostedMcpAccount } from "./hosted-mcp.js"
import {
  OAUTH_AUTHORIZE_PATH,
  OAUTH_CONSENT_PATH,
  OAUTH_DECIDE_PATH,
  OAUTH_RESUME_PATH,
  OAUTH_SIGN_IN_PATH
} from "./oauth-server.js"
import { loginURL } from "./pages/auth-navigation.js"
import { consentPage, consentUnavailablePage, type ConsentRequest } from "./pages/oauth-consent.js"

type Ctx = Context<{ Bindings: CloudEnv }>

export const oauthServerRoutes = new Hono<{ Bindings: CloudEnv }>()

oauthServerRoutes.get("/.well-known/oauth-authorization-server", async (c) => {
  const response = await oauthProviderAuthServerMetadata(createAuth(c.env))(c.req.raw)
  if (!response.ok) return response
  const metadata: unknown = await response.json()
  const headers = new Headers(response.headers)
  headers.delete("content-length")
  return Response.json(
    {
      ...(typeof metadata === "object" && metadata !== null ? metadata : {}),
      service_documentation: CODEVISOR_LINKS.documentation,
      op_policy_uri: CODEVISOR_LINKS.privacyPolicy,
      op_tos_uri: CODEVISOR_LINKS.termsOfService
    },
    { headers }
  )
})

oauthServerRoutes.get(OAUTH_SIGN_IN_PATH, (c) => c.redirect(loginURL(resumePath(c))))

oauthServerRoutes.get(OAUTH_RESUME_PATH, (c) =>
  c.redirect(`${OAUTH_AUTHORIZE_PATH}?${authorizationQuery(queryOf(c)).toString()}`)
)

oauthServerRoutes.get(OAUTH_CONSENT_PATH, async (c) => {
  const session = await createAuth(c.env).api.getSession({ headers: c.req.raw.headers })
  if (session === null) return c.redirect(loginURL(resumePath(c)))

  const request = await consentRequest(c, session.user)
  if (request === undefined) return c.text("This sign-in link is not valid.", 400)
  if (!hostedMcpOpenTo(c.env, session.user)) {
    return consentUnavailablePage(c, request.clientName)
  }
  return consentPage(c, request)
})

oauthServerRoutes.post(OAUTH_DECIDE_PATH, async (c) => {
  const auth = createAuth(c.env)
  if (await acceptsConsent(c)) {
    const session = await auth.api.getSession({ headers: c.req.raw.headers })
    if (session !== null && !hostedMcpOpenTo(c.env, session.user)) {
      return c.json(
        {
          error: "access_denied",
          error_description: "Codevisor apps aren't available for this account yet."
        },
        403
      )
    }
  }
  return auth.handler(c.req.raw)
})

const acceptsConsent = async (c: Ctx): Promise<boolean> => {
  const body: unknown = await c.req.raw
    .clone()
    .json()
    .catch(() => undefined)
  return typeof body === "object" && body !== null && "accept" in body && body.accept === true
}

const signatureParams = ["sig", "exp", "ba_iat", "ba_pl", "ba_param"]

const queryOf = (c: Ctx): URLSearchParams => new URL(c.req.url).searchParams

const resumePath = (c: Ctx): string => `${OAUTH_RESUME_PATH}?${queryOf(c).toString()}`

const authorizationQuery = (signed: URLSearchParams): URLSearchParams => {
  const query = new URLSearchParams(signed)
  for (const name of signatureParams) query.delete(name)
  const prompt = withoutLoginPrompt(query.get("prompt"))
  if (prompt === undefined) query.delete("prompt")
  else query.set("prompt", prompt)
  return query
}

const withoutLoginPrompt = (prompt: string | null): string | undefined => {
  const remaining = (prompt ?? "").split(" ").filter((value) => value !== "" && value !== "login")
  return remaining.length === 0 ? undefined : remaining.join(" ")
}

const consentRequest = async (
  c: Ctx,
  account: HostedMcpAccount
): Promise<ConsentRequest | undefined> => {
  const query = queryOf(c)
  const client = await registeredClient(c.env, query.get("client_id"))
  const redirectUri = query.get("redirect_uri")
  if (client === undefined || redirectUri === null) return undefined
  if (!client.redirectUris.includes(redirectUri)) return undefined

  const redirect = new URL(redirectUri)
  return {
    clientName: client.name?.trim() || "This app",
    returnsToThisComputer: returnsToThisComputer(redirect),
    accountEmail: account.email
  }
}

const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"])

const returnsToThisComputer = (redirect: URL): boolean =>
  loopbackHosts.has(redirect.hostname) || !["http:", "https:"].includes(redirect.protocol)

const registeredClient = async (env: CloudEnv, clientId: string | null) => {
  if (clientId === null) return undefined

  const [client] = await env.DB.select({
    name: oauthClient.name,
    redirectUris: oauthClient.redirectUris
  })
    .from(oauthClient)
    .where(eq(oauthClient.clientId, clientId))
  return client
}
