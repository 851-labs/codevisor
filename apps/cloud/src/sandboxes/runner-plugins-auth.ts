import { credentialPointer, type SharedTokenBundle } from "@codevisor/harness-manager/sign-ins"
import { refreshOAuthGrant } from "@codevisor/mcp/oauth-grant"
import { checkResourceAllowed, type AuthProvider } from "@modelcontextprotocol/client"

import type { CloudEnv } from "../env.js"
import type { RunnerPlugin } from "./runner-plugins-catalog.js"
import type { SandboxServices } from "./services.js"
import { issueSandboxToken } from "./token-routes.js"

export interface PluginAccess {
  readonly env: CloudEnv
  readonly services: SandboxServices
  readonly userId: string
  readonly request: typeof fetch
}

export class PluginSignInRequired extends Error {}

export const pluginAuthorization = async (access: PluginAccess, plugin: RunnerPlugin, url: URL) => {
  const headers = configuredHeaders(plugin)
  const protectedValues = new Set([...headers.values(), ...url.searchParams.values()])
  const check = <T>(value: T): T => {
    const json = JSON.stringify(value)
    for (const secret of protectedValues) {
      if (secret && json.includes(JSON.stringify(secret).slice(1, -1)))
        throw new Error("The plugin returned protected credentials")
    }
    return value
  }
  const authProvider = await authorization(access, plugin, url, protectedValues)
  return { check, options: { requestInit: { headers }, ...(authProvider && { authProvider }) } }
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
  access: PluginAccess,
  plugin: RunnerPlugin,
  url: URL,
  protectedValues: Set<string>
): Promise<AuthProvider | undefined> => {
  const bearer = plugin.bearerToken
  if (bearer) {
    protectedValues.add(bearer)
    return { token: async () => bearer }
  }
  if (plugin.authType === "bearer") throw new PluginSignInRequired()
  if (plugin.authType !== "oauth") return undefined

  const reference = credentialPointer(plugin.oauthCredential)
  if (!reference || !("key" in reference)) throw new PluginSignInRequired()
  const services = scopedServices(access, url)
  const issue = async (rejected?: string) => {
    try {
      const token = await issueSandboxToken(
        access.env,
        services,
        access.userId,
        reference,
        rejected
      )
      if (!token.accessToken) throw new PluginSignInRequired()
      protectedValues.add(token.accessToken)
      return token.accessToken
    } catch {
      throw new PluginSignInRequired()
    }
  }

  let current = await issue()
  return {
    token: async () => current,
    onUnauthorized: async () => {
      current = await issue(current)
    }
  }
}

const scopedServices = ({ services, request }: PluginAccess, url: URL): SandboxServices => {
  const { runtime } = services
  const crypto = runtime.signIns
  if (!crypto) throw new PluginSignInRequired()
  return {
    ...services,
    runtime: {
      ...runtime,
      signIns: {
        open: (ref, sealed) => scopedGrant(crypto.open(ref, sealed), url),
        seal: crypto.seal,
        refresh: (bundle) =>
          refreshOAuthGrant(scopedGrant(bundle, url), {
            fetch: request,
            now: runtime.clock.now
          })
      }
    }
  }
}

const scopedGrant = (bundle: SharedTokenBundle, url: URL) => {
  const valid =
    bundle.harnessId === "mcp" &&
    bundle.ownership === "managed" &&
    checkResourceAllowed({ requestedResource: url, configuredResource: bundle.subject })
  if (!valid) throw new PluginSignInRequired()
  const resource = bundle.credential?.resource
  if (resource !== undefined && resource !== bundle.subject) throw new PluginSignInRequired()
  return { ...bundle, harnessId: "mcp" as const, ownership: "managed" as const }
}
