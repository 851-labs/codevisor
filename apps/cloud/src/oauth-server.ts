import { oauthProvider } from "@better-auth/oauth-provider"
import { jwt } from "better-auth/plugins"

import type { CloudBindings } from "./env.js"
import {
  ACCESS_TOKEN_LIFETIME_SECONDS,
  HOSTED_MCP_SCOPES,
  hostedMcpResource,
  REFRESH_TOKEN_IDLE_LIFETIME_SECONDS
} from "./hosted-mcp.js"

export const OAUTH_SIGN_IN_PATH = "/oauth/sign-in"
export const OAUTH_RESUME_PATH = "/oauth/resume"
export const OAUTH_CONSENT_PATH = "/oauth/consent"
export const OAUTH_AUTHORIZE_PATH = "/api/auth/oauth2/authorize"
export const OAUTH_DECIDE_PATH = "/api/auth/oauth2/consent"
export const OAUTH_UNUSED_PATHS = [
  "/token",
  "/oauth2/continue",
  "/oauth2/create-client",
  "/oauth2/delete-client",
  "/oauth2/delete-consent",
  "/oauth2/end-session",
  "/oauth2/get-client",
  "/oauth2/get-clients",
  "/oauth2/get-consent",
  "/oauth2/get-consents",
  "/oauth2/introspect",
  "/oauth2/public-client",
  "/oauth2/public-client-prelogin",
  "/oauth2/update-client",
  "/oauth2/update-consent",
  "/oauth2/userinfo"
]

export const oauthServerPlugins = (env: Pick<CloudBindings, "PUBLIC_BASE_URL">) => [
  jwt({
    disableSettingJwtHeader: true,
    jwt: { issuer: env.PUBLIC_BASE_URL, audience: hostedMcpResource(env) }
  }),
  oauthProvider({
    loginPage: OAUTH_SIGN_IN_PATH,
    consentPage: OAUTH_CONSENT_PATH,
    scopes: [...HOSTED_MCP_SCOPES],
    validAudiences: [hostedMcpResource(env)],
    grantTypes: ["authorization_code", "refresh_token"],
    allowDynamicClientRegistration: true,
    allowUnauthenticatedClientRegistration: true,
    accessTokenExpiresIn: ACCESS_TOKEN_LIFETIME_SECONDS,
    refreshTokenExpiresIn: REFRESH_TOKEN_IDLE_LIFETIME_SECONDS,
    silenceWarnings: { oauthAuthServerConfig: true }
  })
]
