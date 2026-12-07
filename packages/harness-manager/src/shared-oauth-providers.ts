import { createHash } from "node:crypto"
import { readFile, realpath } from "node:fs/promises"
import { join, resolve } from "node:path"

import { antigravityAuthPath, parseAntigravityAuth } from "./antigravity-credentials.js"
import { claudeKeychainAccount, claudeKeychainService } from "./claude-profile-login.js"
import type { HarnessAuthExec } from "./harness-auth-types.js"
import { errnoCode, recordOrEmpty } from "./json-values.js"
import { museAuthPath, parseMuseAuth } from "./muse-credentials.js"
import type { SharedOAuthHarness, SharedTokenBundle } from "./shared-credential-types.js"
import { optionalString, parseCodexOAuth, sharedApiKey } from "./shared-oauth-refresh.js"

export { parseCodexOAuth, refreshSharedOAuth, sharedApiKey } from "./shared-oauth-refresh.js"

const jsonFile = async (path: string): Promise<Record<string, unknown> | undefined> => {
  try {
    return recordOrEmpty(JSON.parse(await readFile(path, "utf8")))
  } catch (cause) {
    if (errnoCode(cause) === "ENOENT") return undefined
    throw new Error("Saved sign-in could not be read", { cause })
  }
}

export const sharedOAuthIdentity = (
  bundle: Pick<SharedTokenBundle, "harnessId" | "subject" | "organizationId">
): string =>
  `shared-${createHash("sha256")
    .update(JSON.stringify([bundle.harnessId, bundle.subject, bundle.organizationId ?? ""]))
    .digest("hex")
    .slice(0, 32)}`

export const parseClaudeOAuth = (
  document: unknown,
  settings: unknown,
  ownership: SharedTokenBundle["ownership"]
): SharedTokenBundle | undefined => {
  const token = recordOrEmpty(recordOrEmpty(document).claudeAiOauth)
  const identity = recordOrEmpty(recordOrEmpty(settings).oauthAccount)
  const accessToken = optionalString(token.accessToken)
  const subject = optionalString(identity.accountUuid)
  const organizationId = optionalString(identity.organizationUuid)
  if (!accessToken || !subject || typeof token.expiresAt !== "number") return undefined
  const email = optionalString(identity.emailAddress)
  const refreshToken = ownership === "managed" ? optionalString(token.refreshToken) : undefined
  const scopes = Array.isArray(token.scopes)
    ? token.scopes.filter((scope): scope is string => typeof scope === "string")
    : undefined
  return {
    harnessId: "claude-code",
    subject,
    accessToken,
    expiresAt: token.expiresAt,
    ownership,
    ...(organizationId ? { organizationId } : {}),
    ...(email ? { email } : {}),
    ...(refreshToken ? { refreshToken } : {}),
    ...(scopes ? { scopes } : {})
  }
}

export const readNativeOAuth = async (options: {
  readonly harnessId: SharedOAuthHarness
  readonly directory: string
  readonly isDefault: boolean
  readonly ownership: SharedTokenBundle["ownership"]
  readonly env: NodeJS.ProcessEnv
  readonly exec: HarnessAuthExec
  readonly platform?: string
  readonly keychainService?: string
}): Promise<SharedTokenBundle | undefined> => {
  const { harnessId, directory, ownership } = options
  if (harnessId === "muse-code") {
    if (options.isDefault && options.env.META_API_KEY)
      return sharedApiKey(harnessId, options.env.META_API_KEY)
    const document = await jsonFile(museAuthPath(directory))
    return document === undefined ? undefined : parseMuseAuth(document, ownership)
  }
  if (harnessId === "antigravity") {
    if (options.isDefault) return undefined
    const document = await jsonFile(antigravityAuthPath(directory))
    return document === undefined ? undefined : parseAntigravityAuth(document, ownership)
  }
  const key = harnessId === "codex" ? options.env.OPENAI_API_KEY : options.env.ANTHROPIC_API_KEY
  if (options.isDefault && key) return sharedApiKey(harnessId, key)
  let document = await jsonFile(
    join(directory, harnessId === "codex" ? "auth.json" : ".credentials.json")
  )
  if ((options.platform ?? process.platform) === "darwin") {
    const canonical = await realpath(directory).catch(() => resolve(directory))
    const service =
      harnessId === "codex"
        ? "Codex Auth"
        : (options.keychainService ??
          claudeKeychainService(directory, options.isDefault && !options.env.CLAUDE_CONFIG_DIR))
    const account =
      harnessId === "codex"
        ? `cli|${createHash("sha256").update(canonical).digest("hex").slice(0, 16)}`
        : claudeKeychainAccount(options.env)
    try {
      const stored = await options.exec(
        "/usr/bin/security",
        ["find-generic-password", "-s", service, "-a", account, "-w"],
        { timeout: 5_000, maxBuffer: 100_000 }
      )
      document = recordOrEmpty(JSON.parse(stored.stdout))
    } catch {}
  }
  if (document === undefined) return undefined
  if (harnessId === "codex") return parseCodexOAuth(document, ownership)
  let settings = await jsonFile(join(directory, ".claude.json"))
  if (settings === undefined && options.isDefault && options.env.HOME) {
    settings = await jsonFile(join(options.env.HOME, ".claude.json"))
  }
  return parseClaudeOAuth(document, settings, ownership)
}
