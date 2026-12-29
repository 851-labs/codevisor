import { createHash } from "node:crypto"

import { recordOrEmpty } from "./json-values.js"
import {
  OAuthRefreshRejected,
  OAuthRefreshUnavailable,
  SharedCredentialError,
  type SharedOAuthHarness,
  type SharedTokenBundle
} from "./shared-credential-types.js"
import { refreshProviderOAuth } from "./shared-provider-oauth.js"

export const optionalString = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined
export const tokenClaims = (token: string): Record<string, unknown> => {
  try {
    return recordOrEmpty(
      JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"))
    )
  } catch {
    return {}
  }
}
const refreshRejection = async (response: Response): Promise<SharedCredentialError> => {
  if (isServerTrouble(response.status))
    return new OAuthRefreshUnavailable(`HTTP ${response.status}`)
  const body = recordOrEmpty(await response.json().catch(() => undefined))
  return new OAuthRefreshRejected(response.status, optionalString(body.error))
}
const isServerTrouble = (status: number): boolean => status === 429 || status >= 500
export const sharedOAuthIdentity = (
  bundle: Pick<SharedTokenBundle, "harnessId" | "subject" | "organizationId">
): string =>
  `shared-${createHash("sha256")
    .update(JSON.stringify([bundle.harnessId, bundle.subject, bundle.organizationId ?? ""]))
    .digest("hex")
    .slice(0, 32)}`

export const sharedApiKey = (harnessId: SharedOAuthHarness, key: string): SharedTokenBundle => ({
  harnessId,
  authMethod: "apiKey",
  subject: `key:${createHash("sha256").update(key).digest("hex")}`,
  accessToken: key,
  expiresAt: Number.MAX_SAFE_INTEGER,
  ownership: "managed"
})

export const parseCodexOAuth = (
  document: unknown,
  ownership: SharedTokenBundle["ownership"]
): SharedTokenBundle | undefined => {
  const tokens = recordOrEmpty(recordOrEmpty(document).tokens)
  const accessToken = optionalString(tokens.access_token)
  if (!accessToken) {
    const key = optionalString(recordOrEmpty(document).OPENAI_API_KEY)
    return key ? sharedApiKey("codex", key) : undefined
  }
  const access = tokenClaims(accessToken)
  const idToken = optionalString(tokens.id_token)
  const identity = idToken ? tokenClaims(idToken) : access
  const auth = recordOrEmpty(
    identity["https://api.openai.com/auth"] ?? access["https://api.openai.com/auth"]
  )
  const subject = optionalString(auth.chatgpt_user_id) ?? optionalString(identity.sub)
  const organizationId =
    optionalString(tokens.account_id) ?? optionalString(auth.chatgpt_account_id)
  if (!subject || !organizationId || typeof access.exp !== "number") return undefined
  const email = optionalString(identity.email)
  const planType = optionalString(auth.chatgpt_plan_type)
  const refreshToken = ownership === "managed" ? optionalString(tokens.refresh_token) : undefined
  return {
    harnessId: "codex",
    subject,
    organizationId,
    accessToken,
    expiresAt: access.exp * 1000,
    ownership,
    ...(email ? { email } : {}),
    ...(planType ? { planType } : {}),
    ...(idToken ? { idToken } : {}),
    ...(refreshToken ? { refreshToken } : {})
  }
}

export const refreshSharedOAuth = async (
  bundle: SharedTokenBundle,
  request: typeof fetch = fetch,
  now = Date.now()
): Promise<SharedTokenBundle> => {
  if (bundle.ownership !== "managed" || !bundle.refreshToken)
    throw new SharedCredentialError("reauthenticate")
  if (["pi", "opencode", "grok-build"].includes(bundle.harnessId))
    return refreshProviderOAuth(bundle, request, now)
  const codex = bundle.harnessId === "codex"
  const response = await request(
    codex ? "https://auth.openai.com/oauth/token" : "https://platform.claude.com/v1/oauth/token",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(codex ? {} : { "anthropic-beta": "oauth-2025-04-20" })
      },
      body: JSON.stringify({
        grant_type: "refresh_token",
        refresh_token: bundle.refreshToken,
        client_id: codex ? "app_EMoamEEZ73f0CkXaXp7hrann" : "9d1c250a-e61b-44d9-88ed-5944d1962f5e"
      }),
      redirect: "error",
      signal: AbortSignal.timeout(15_000)
    }
  )
  if (!response.ok) throw await refreshRejection(response)
  const value = recordOrEmpty(await response.json())
  const accessToken = optionalString(value.access_token)
  const refreshToken = optionalString(value.refresh_token) ?? bundle.refreshToken
  if (!accessToken) throw new SharedCredentialError("reauthenticate")
  if (codex) {
    const updated = parseCodexOAuth(
      {
        tokens: {
          access_token: accessToken,
          refresh_token: refreshToken,
          id_token: value.id_token ?? bundle.idToken,
          account_id: bundle.organizationId
        }
      },
      "managed"
    )
    if (updated === undefined) throw new SharedCredentialError("reauthenticate")
    return updated
  }
  if (
    typeof value.expires_in !== "number" ||
    !Number.isFinite(value.expires_in) ||
    value.expires_in <= 0
  )
    throw new SharedCredentialError("reauthenticate")
  return { ...bundle, accessToken, refreshToken, expiresAt: now + value.expires_in * 1000 }
}
