import { credentialPointer, type SharedTokenBundle } from "@codevisor/harness-manager/sign-ins"
import { refreshOAuthGrant } from "@codevisor/mcp/oauth-grant"
import type { AuthProvider } from "@modelcontextprotocol/client"

import type { CloudEnv } from "../env.js"
import { PluginSignInRequired, requireMcpGrant } from "./runner-plugins-auth.js"
import type { RunnerPlugin } from "./runner-plugins-catalog.js"
import type { SandboxServices } from "./services.js"
import { issueSandboxToken } from "./token-routes.js"
import type { CredentialReference } from "./tokens.js"

export interface PluginAccess {
  readonly env: CloudEnv
  readonly services: SandboxServices
  readonly userId: string
  readonly request: typeof fetch
}

type ValidateGrant = (bundle: SharedTokenBundle) => void

export type IssueCredential = (
  reference: CredentialReference,
  validate: ValidateGrant,
  rejected?: string
) => Promise<SharedTokenBundle>

export const pluginAuthorization = async (access: PluginAccess, plugin: RunnerPlugin, url: URL) => {
  const headers = configuredHeaders(plugin)
  const protectedValues = new Set([...headers.values(), ...url.searchParams.values()])
  const check = <T>(value: T): T => {
    const json = JSON.stringify(value)
    if (json === undefined) return value
    for (const secret of protectedValues) {
      if (secret && json.includes(JSON.stringify(secret).slice(1, -1)))
        throw new Error("The plugin returned protected credentials")
    }
    return value
  }

  const issue = credentialIssuer(access, protectedValues)
  const authProvider = await authorization(issue, plugin, url, protectedValues)
  return {
    check,
    issue,
    options: { requestInit: { headers }, ...(authProvider && { authProvider }) }
  }
}

const forbidden =
  /^(?:host|connection|upgrade|te|trailer|content-length|transfer-encoding|keep-alive|forwarded|expect|accept-encoding|via|origin|referer|cookie2|set-cookie)$|^(?:proxy-|x-forwarded-|mcp-|sec-)/i

const configuredHeaders = (plugin: RunnerPlugin) => {
  const headers = new Headers(plugin.headers)
  for (const name of headers.keys()) {
    if (forbidden.test(name)) throw new Error("Unsupported plugin header")
  }
  if (headers.has("authorization") && (plugin.authType === "oauth" || plugin.bearerToken))
    throw new PluginSignInRequired()
  return headers
}

const authorization = async (
  issue: IssueCredential,
  plugin: RunnerPlugin,
  url: URL,
  protectedValues: Set<string>
): Promise<AuthProvider | undefined> => {
  const bearer = plugin.bearerToken
  if (bearer) {
    if (plugin.authType === "oauth" || plugin.oauthCredential != null)
      throw new PluginSignInRequired()
    protectedValues.add(bearer)
    return { token: async () => bearer }
  }
  if (plugin.authType === "bearer") throw new PluginSignInRequired()
  if (plugin.authType !== "oauth") return undefined

  const reference = credentialPointer(plugin.oauthCredential)
  if (!reference || !("key" in reference)) throw new PluginSignInRequired()
  const token = async (rejected?: string) => {
    const grant = await issue(reference, (bundle) => requireMcpGrant(bundle, url), rejected)
    return grant.accessToken
  }

  let current = await token()
  return {
    token: async () => current,
    onUnauthorized: async () => {
      current = await token(current)
    }
  }
}

const credentialIssuer =
  (access: PluginAccess, protectedValues: Set<string>): IssueCredential =>
  async (reference, validate, rejected) => {
    protectedValues.add(reference.key)
    const scoped = (bundle: SharedTokenBundle) => {
      validate(bundle)
      protectGrant(bundle, protectedValues)
    }

    try {
      const services = scopedServices(access)
      return await issueSandboxToken(
        access.env,
        services,
        access.userId,
        reference,
        rejected,
        scoped
      )
    } catch {
      throw new PluginSignInRequired()
    }
  }

const scopedServices = ({ services, request }: PluginAccess): SandboxServices => {
  const { runtime } = services
  const crypto = runtime.signIns
  if (!crypto) throw new PluginSignInRequired()
  return {
    ...services,
    runtime: {
      ...runtime,
      signIns: {
        ...crypto,
        refresh: async (bundle) => {
          if (bundle.authMethod === "apiKey" || bundle.credential?.managedClient !== undefined)
            throw new PluginSignInRequired()
          const refreshed = await refreshOAuthGrant(
            { ...bundle, harnessId: "mcp", ownership: "managed" },
            { fetch: request, now: runtime.clock.now }
          )
          return { ...refreshed, harnessId: bundle.harnessId }
        }
      }
    }
  }
}

const protectGrant = (bundle: SharedTokenBundle, protectedValues: Set<string>) => {
  protectedValues.add(bundle.accessToken)
  if (bundle.refreshToken) protectedValues.add(bundle.refreshToken)
  const { secrets, client } = bundle.credential ?? {}
  if (typeof client === "object" && client && "client_secret" in client) {
    if (typeof client.client_secret === "string") protectedValues.add(client.client_secret)
  }
  if (typeof secrets !== "object" || !secrets) return
  for (const value of Object.values(secrets)) {
    if (typeof value === "string") protectedValues.add(value)
  }
}
