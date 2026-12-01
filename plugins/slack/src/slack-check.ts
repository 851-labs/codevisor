import { accountFromMeta, invalidAccountFieldError } from "@codevisor/plugin-kit"

import { identityReply } from "./slack-api-schemas.js"
import { type Fetch, rejectsToken, slackApi, SlackApiError } from "./slack-api.js"

export interface CheckedSlackAccount {
  [key: string]: unknown
  identity: string
  label: string
}

export const requiredUserScopes = [
  "channels:history",
  "channels:read",
  "chat:write",
  "files:read",
  "files:write",
  "groups:history",
  "groups:read",
  "im:history",
  "im:read",
  "im:write",
  "mpim:history",
  "mpim:read",
  "reactions:read",
  "reactions:write",
  "search:read",
  "users:read",
  "users:read.email"
]

export const checkSlackAccount = async (
  fetcher: Fetch,
  meta: Record<string, unknown> | undefined
): Promise<CheckedSlackAccount> => {
  const fields = accountFromMeta(meta)?.fields ?? {}
  requireSigningSecret(fields.signingSecret)
  const token = requireUserToken(fields.userToken)

  const reply = await slackApi(fetcher, token).callWithScopes("auth.test").catch(rejectedCheck)
  requireScopes(reply.scopes)

  const me = identityReply.parse(reply.body)
  return { identity: workspaceHost(me.url), label: me.team }
}

const workspaceHost = (url: string): string => URL.parse(url)?.host ?? url

const tokenError = (message: string) => invalidAccountFieldError("userToken", message)

const requireUserToken = (value: unknown): string => {
  const token = typeof value === "string" ? value.trim() : ""
  if (token.startsWith(userTokenPrefix)) return token

  throw tokenError(tokenHints.find(([prefix]) => token.startsWith(prefix))?.[1] ?? notAUserToken)
}

const userTokenPrefix = "xoxp-"

const notAUserToken =
  "That isn't a User OAuth Token. Copy the one under OAuth Tokens on your app's Install App page in Slack. It starts with xoxp-."

const tokenHints: ReadonlyArray<readonly [string, string]> = [
  [
    "xoxb-",
    "That's the Bot User OAuth Token. Copy the User OAuth Token instead. It starts with xoxp-."
  ],
  [
    "xapp-",
    "That's an app-level token. Copy the User OAuth Token from the Install App page instead. It starts with xoxp-."
  ],
  [
    "xoxe",
    "That's a configuration token. Copy the User OAuth Token from the Install App page instead. It starts with xoxp-."
  ]
]

const requireSigningSecret = (value: unknown): void => {
  if (typeof value === "string" && signingSecretPattern.test(value.trim())) return

  throw invalidAccountFieldError(
    "signingSecret",
    "That isn't a Signing Secret. On Basic Information, click Show next to Signing Secret and copy all 32 letters and numbers. Don't use the Client Secret or Verification Token."
  )
}

const signingSecretPattern = /^[0-9a-f]{32}$/i

const rejectedCheck = (error: unknown): never => {
  if (error instanceof SlackApiError && rejectsToken(error)) throw tokenError(tokenRejected)
  if (error instanceof SlackApiError) throw tokenError(error.message)

  throw tokenError(
    `Couldn't reach Slack to check the token: ${error instanceof Error ? error.message : String(error)}`
  )
}

const tokenRejected =
  "Slack didn't accept that token. Copy the User OAuth Token again from your app's Install App page. If you removed the app from your workspace, install it again first."

const requireScopes = (granted: ReadonlyArray<string>): void => {
  const missing = requiredUserScopes.filter((scope) => !granted.includes(scope))
  if (missing.length === 0) return

  throw tokenError(
    `This token is missing permissions Codevisor needs: ${missing.join(", ")}. Add them under User Token Scopes on your app's OAuth & Permissions page, reinstall the app, and paste the new token. Or start over with Create Slack App.`
  )
}
