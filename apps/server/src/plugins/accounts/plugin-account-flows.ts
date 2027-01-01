import { randomUUID } from "node:crypto"

import {
  isoTimestamp,
  type McpServer,
  type PluginAccount,
  type PluginAccountOAuthStart,
  type PluginAccountSpec,
  type PluginOAuthSpec
} from "@codevisor/api"
import { managedTokenFetch, type ManagedOAuthClients } from "@codevisor/mcp"

import { HttpFailure } from "../../server-context.js"
import { githubInstallationUrl } from "./github-account-setup.js"
import { type InstalledOAuthClients, noInstalledOAuthClients } from "./installed-oauth-clients.js"
import type { SplitFieldValues } from "./plugin-account-fields.js"
import {
  beginPluginOAuth,
  exchangePluginCode,
  fetchAccountIdentity,
  type AccountIdentity,
  newFlowId,
  newNonce,
  oauthBundle,
  oauthFlowLifetimeMs,
  parseFlowState,
  type OAuthClient,
  type PendingOAuthFlow
} from "./plugin-account-oauth.js"
import type {
  CredentialReference,
  PluginAccountRecord,
  PluginAccountStore
} from "./plugin-account-store.js"
import type { AccountCheck, AccountChecker, PluginVault } from "./plugin-accounts.js"
import {
  makePendingOAuthFlows,
  memoryPendingOAuthStorage,
  type PendingOAuthStorage
} from "./plugin-oauth-pending.js"
import { type OAuthRedirects, planRedirect } from "./plugin-oauth-redirects.js"

export interface OAuthStartInput {
  readonly label?: string
  readonly callbackScheme?: string
  readonly crossDevice?: boolean
  readonly previous: PluginAccountRecord | undefined
  readonly split: SplitFieldValues
}

export interface PluginOAuthFlowsDeps {
  readonly store: PluginAccountStore
  readonly vault: PluginVault
  readonly server: (serverId: string) => Promise<McpServer>
  readonly check?: AccountChecker | undefined
  readonly redirects: OAuthRedirects
  readonly pendingStorage?: PendingOAuthStorage | undefined
  readonly managedClients?: ManagedOAuthClients | undefined
  readonly installedClients?: InstalledOAuthClients | undefined
  readonly now: () => number
  readonly fetch?: typeof fetch
  readonly save: (record: PluginAccountRecord) => Promise<PluginAccount>
}

export const makePluginOAuthFlows = (deps: PluginOAuthFlowsDeps) => {
  const installedClients = deps.installedClients ?? noInstalledOAuthClients
  const pending = makePendingOAuthFlows(
    deps.pendingStorage ?? memoryPendingOAuthStorage(),
    deps.now
  )

  const takeFlow = async (state: string) => {
    const parsed = parseFlowState(state)
    return parsed === undefined ? undefined : pending.take(parsed.flowId, parsed.nonce)
  }

  const checkSignIn = async (
    flow: PendingOAuthFlow,
    accountId: string,
    accessToken: string
  ): Promise<AccountCheck> => {
    if (deps.check === undefined) return {}

    const server = await deps.server(flow.serverId)
    const fields = { ...flow.values, ...flow.secrets }
    return (await deps.check(server, { id: accountId, accessToken, fields })) ?? {}
  }

  const finish = async (flow: PendingOAuthFlow, spec: PluginOAuthSpec, code: string) => {
    const fetchToken = tokenFetcher(spec, deps)
    const tokens = await exchangePluginCode(spec, flow, code, fetchToken)
    const accountId = flow.accountId ?? randomUUID()
    const found = await fetchAccountIdentity(spec, tokens.access_token, deps.fetch)
    const checked = await checkSignIn(flow, accountId, tokens.access_token)
    const signedIn = signedInAccount(flow, found, checked)
    if (flow.accountId !== undefined) {
      const previous = await deps.store.get(flow.accountId)
      checkReturningAccount(
        previous,
        flow.plugin,
        checked.identity ?? found.identity,
        found.routeKey
      )
    }
    const credential = await deps.vault.create(
      oauthBundle(spec, flow, tokens, signedIn.identity, deps.now())
    )
    await deps.save(oauthRecord(flow, accountId, signedIn, tokens.scope, credential))
  }

  return {
    start: async (
      server: McpServer,
      spec: PluginAccountSpec,
      input: OAuthStartInput
    ): Promise<PluginAccountOAuthStart> => {
      const oauth = requireOAuth(spec, server)
      const client = await oauthClient(
        server,
        oauth,
        input.split,
        installedClients,
        deps.managedClients
      )
      const flowId = newFlowId()
      const nonce = newNonce()
      const redirect = await planRedirect(
        {
          oauth,
          client,
          flowId,
          nonce,
          callbackScheme: input.callbackScheme,
          crossDevice: input.crossDevice === true
        },
        deps.redirects
      )
      const started = await beginPluginOAuth(oauth, client, redirect.redirectUri, redirect.state)
      const installation =
        input.previous === undefined
          ? githubInstallationUrl(server.catalogId, oauth, started.authorizationUrl)
          : undefined
      await pending.add({
        spec: oauth,
        flow: pendingFlow(server, input, {
          flowId,
          nonce,
          client,
          redirectUri: redirect.redirectUri,
          started,
          expiresAt: deps.now() + oauthFlowLifetimeMs
        })
      })
      return {
        flowId,
        authorizationUrl: installation ?? started.authorizationUrl,
        ...(redirect.callbackScheme === undefined
          ? {}
          : { callbackScheme: redirect.callbackScheme })
      }
    },
    owns: async (state: string): Promise<boolean> => {
      const parsed = parseFlowState(state)
      return parsed !== undefined && (await pending.has(parsed.flowId))
    },
    complete: async (state: string, code: string | undefined, error?: string): Promise<void> => {
      const entry = await takeFlow(state)
      if (entry === undefined) throw new HttpFailure(400, "This sign-in link expired. Start again.")
      if (code === undefined)
        throw new HttpFailure(400, `Sign-in was cancelled (${error ?? "no code"})`)
      await finish(entry.flow, entry.spec, code)
    }
  }
}

interface FlowParts {
  readonly flowId: string
  readonly nonce: string
  readonly client: OAuthClient
  readonly redirectUri: string
  readonly started: { readonly codeVerifier: string }
  readonly expiresAt: number
}

const pendingFlow = (
  server: McpServer,
  input: OAuthStartInput,
  parts: FlowParts
): PendingOAuthFlow => ({
  flowId: parts.flowId,
  nonce: parts.nonce,
  serverId: server.id,
  plugin: server.catalogId ?? server.name,
  ...(input.previous === undefined ? {} : { accountId: input.previous.id }),
  ...flowLabel(input),
  values: input.split.values,
  secrets: input.split.secrets,
  client: parts.client,
  redirectUri: parts.redirectUri,
  codeVerifier: parts.started.codeVerifier,
  expiresAt: parts.expiresAt
})

const flowLabel = (input: OAuthStartInput): { readonly label?: string } => {
  const label = input.label === undefined ? input.previous?.label : input.label.trim()
  return label === undefined || label === "" ? {} : { label }
}

interface SignedInAccount {
  readonly identity: string
  readonly label?: string
  readonly routeKey?: string
  readonly routeKeys?: ReadonlyArray<string>
}

const signedInAccount = (
  flow: PendingOAuthFlow,
  found: AccountIdentity,
  checked: AccountCheck
): SignedInAccount => {
  const label = flow.label ?? checked.label
  return {
    identity: checked.identity ?? found.identity ?? label ?? "Account",
    ...(label === undefined ? {} : { label }),
    ...(found.routeKey === undefined ? {} : { routeKey: found.routeKey }),
    ...(checked.routeKeys === undefined ? {} : { routeKeys: checked.routeKeys })
  }
}

const checkReturningAccount = (
  previous: PluginAccountRecord | undefined,
  plugin: string,
  identity: string | undefined,
  routeKey: string | undefined
): void => {
  if (previous === undefined || previous.plugin !== plugin)
    throw new HttpFailure(409, "This account was removed. Add it again to sign in.")
  if (previous.routeKey !== undefined && previous.routeKey !== routeKey)
    throw new HttpFailure(409, differentAccount)
  if (!identity || previous.identity !== identity) throw new HttpFailure(409, differentAccount)
}

const differentAccount = "Couldn’t verify the same account. Try again or add it separately."

const oauthRecord = (
  flow: PendingOAuthFlow,
  accountId: string,
  account: SignedInAccount,
  scope: string | undefined,
  credential: CredentialReference
): PluginAccountRecord => ({
  id: accountId,
  plugin: flow.plugin,
  ...account,
  method: "oauth2",
  values: flow.values,
  secretsSet: Object.keys(flow.secrets).toSorted(),
  ...(scope === undefined ? {} : { scopes: scope.split(" ") }),
  status: "ok",
  createdAt: isoTimestamp(),
  signInRevision: randomUUID(),
  credential
})

const requireOAuth = (spec: PluginAccountSpec, server: McpServer): PluginOAuthSpec => {
  if (spec.oauth !== undefined) return spec.oauth
  throw new HttpFailure(400, `${server.name} doesn't sign in with OAuth`)
}

const tokenFetcher = (spec: PluginOAuthSpec, deps: PluginOAuthFlowsDeps): typeof fetch => {
  const base = deps.fetch ?? fetch
  if (spec.client !== "managed") return base
  const clients = requireManaged(deps.managedClients)
  const exchange = managedTokenFetch({ client: spec.provider, clients }, base)
  return (url, init) => exchange(url instanceof Request ? url.url : url, init)
}

const requireManaged = (clients?: ManagedOAuthClients): ManagedOAuthClients => {
  if (clients === undefined)
    throw new HttpFailure(400, "Codevisor's shared client isn't available yet")
  return clients
}

const oauthClient = async (
  server: McpServer,
  oauth: PluginOAuthSpec,
  split: SplitFieldValues,
  installedClients: InstalledOAuthClients,
  managed?: ManagedOAuthClients
): Promise<OAuthClient> => {
  if (oauth.client === "managed") {
    const { clientId } = await requireManaged(managed).client(oauth.provider)
    return { clientId }
  }
  if (oauth.client === "installed") return installedClient(server, oauth, installedClients)

  return userClient(split)
}

const installedClient = async (
  server: McpServer,
  oauth: PluginOAuthSpec,
  installedClients: InstalledOAuthClients
): Promise<OAuthClient> => {
  const client = await installedClients(oauth.provider)
  if (client !== undefined) return client

  throw new HttpFailure(409, `${server.name} sign-in isn't set up in this build of Codevisor`)
}

const userClient = (split: SplitFieldValues): OAuthClient => {
  const clientId = split.values.clientId
  if (typeof clientId !== "string") throw new HttpFailure(400, "OAuth client ID is required")
  const clientSecret = split.secrets.clientSecret
  return { clientId, ...(clientSecret === undefined ? {} : { clientSecret }) }
}
