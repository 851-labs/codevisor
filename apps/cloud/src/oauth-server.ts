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
export const OAUTH_SESSION_JWT_PATH = "/token"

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
