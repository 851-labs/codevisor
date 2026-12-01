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
  "That doesn't look like a User OAuth Token. In your app’s settings on api.slack.com/apps, copy it from OAuth & Permissions; it starts with xoxp-."

const tokenHints: ReadonlyArray<readonly [string, string]> = [
  [
    "xoxb-",
    "That's the Bot User OAuth Token. Copy the User OAuth Token instead; it starts with xoxp-."
  ],
  [
    "xapp-",
    "That's an app-level token. Copy the User OAuth Token from OAuth & Permissions instead; it starts with xoxp-."
  ],
  [
    "xoxe",
    "That's a configuration token. Copy the User OAuth Token from OAuth & Permissions instead; it starts with xoxp-."
  ]
]

const requireSigningSecret = (value: unknown): void => {
  if (typeof value === "string" && signingSecretPattern.test(value.trim())) return

  throw invalidAccountFieldError(
    "signingSecret",
    "That doesn't look like a Signing Secret. In your app’s settings, open Basic Information and copy the Signing Secret under App Credentials: it's 32 letters and numbers."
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
  "Slack didn't accept that token. Copy the User OAuth Token again from OAuth & Permissions in your app’s settings."

const requireScopes = (granted: ReadonlyArray<string>): void => {
  const missing = requiredUserScopes.filter((scope) => !granted.includes(scope))
  if (missing.length === 0) return

  throw tokenError(
    `Your Slack app is missing ${missing.join(", ")}. Create it again with Create Slack App, or add those User Token Scopes under OAuth & Permissions and reinstall it.`
  )
}
