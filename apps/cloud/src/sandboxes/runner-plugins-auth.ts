import type {
  ConfigField,
  ConfigFieldValue,
  PluginAccountSpec,
  PluginOAuthSpec
} from "@codevisor/api"
import type { SharedTokenBundle } from "@codevisor/harness-manager/sign-ins"
import { checkResourceAllowed } from "@modelcontextprotocol/client"
import { z } from "zod"

import type { RunnerPluginAccount } from "./runner-plugins-catalog.js"

export class PluginSignInRequired extends Error {}

export const requireMcpGrant = (bundle: SharedTokenBundle, url: URL) => {
  const valid =
    bundle.harnessId === "mcp" &&
    bundle.ownership === "managed" &&
    bundle.authMethod === undefined &&
    bundle.accessToken &&
    checkResourceAllowed({ requestedResource: url, configuredResource: bundle.subject })
  if (!valid) throw new PluginSignInRequired()
  const resource = bundle.credential?.resource
  if (resource !== undefined && resource !== bundle.subject) throw new PluginSignInRequired()
}

export const requireAccountGrant = (
  grant: SharedTokenBundle,
  account: RunnerPluginAccount,
  spec: PluginAccountSpec
) => {
  const method = spec.oauth ? "oauth2" : "fields"
  const valid =
    grant.harnessId === "plugin" &&
    grant.ownership === "managed" &&
    account.method === method &&
    account.status === "ok"
  if (!valid) throw new PluginSignInRequired()
  accountFields(spec, account, grant)
  if (grant.providerId !== undefined) {
    const bound =
      grant.providerId === account.plugin &&
      grant.subject === account.id &&
      grant.refreshToken === undefined
    if (!bound) throw new PluginSignInRequired()
    if (spec.oauth) {
      if (!grant.accessToken || grant.authMethod !== undefined) throw new PluginSignInRequired()
      return
    }
  } else if (spec.oauth) return requireOAuthGrant(grant, account, spec.oauth)

  const fields =
    grant.authMethod === "apiKey" && grant.accessToken === "" && grant.refreshToken === undefined
  if (!fields) throw new PluginSignInRequired()
}

const oauthMetadata = z.object({
  issuer: z.string(),
  authorization_endpoint: z.string(),
  token_endpoint: z.string()
})

const requireOAuthGrant = (
  grant: SharedTokenBundle,
  account: RunnerPluginAccount,
  oauth: PluginOAuthSpec
) => {
  const issuer = new URL(oauth.authorizeUrl).origin
  const metadata = oauthMetadata.safeParse(grant.credential?.authorizationServerMetadata)
  const managedClient = oauth.client === "managed" ? oauth.provider : undefined
  const valid =
    grant.authMethod === undefined &&
    grant.accessToken &&
    grant.subject === account.identity &&
    grant.credential?.managedClient === managedClient &&
    grant.credential?.authorizationServerUrl === issuer &&
    metadata.success &&
    metadata.data.issuer === issuer &&
    metadata.data.authorization_endpoint === oauth.authorizeUrl &&
    metadata.data.token_endpoint === oauth.tokenUrl
  if (!valid) throw new PluginSignInRequired()
}

const secretValues = z.record(z.string(), z.string())

export const accountFields = (
  spec: PluginAccountSpec,
  account: RunnerPluginAccount,
  bundle: SharedTokenBundle
) => {
  const secrets = secretValues.safeParse(bundle.credential?.secrets ?? {})
  if (!secrets.success) throw new PluginSignInRequired()
  const fields: Record<string, ConfigFieldValue> = {}
  for (const field of spec.fields) {
    if (!applies(field, account.values)) continue
    const secret = field.type === "secret"
    const source = secret ? secrets.data : account.values
    const value = Object.hasOwn(source, field.key) ? source[field.key] : undefined
    if (value === undefined || value === "") {
      if (field.required) throw new PluginSignInRequired()
      continue
    }
    if (secret && !account.secretsSet.includes(field.key)) throw new PluginSignInRequired()
    if (spec.oauth && field.key === "clientSecret") continue
    fields[field.key] = value
  }
  return fields
}

const applies = (field: ConfigField, values: Readonly<Record<string, ConfigFieldValue>>) => {
  if (!field.when) return true
  const matches = values[field.when.key] === field.when.value
  return field.when.op === "eq" ? matches : !matches
}
