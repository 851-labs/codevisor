import type { McpServerRecord } from "@codevisor/db"
import { discoverOAuthServerInfo, selectResourceURL } from "@modelcontextprotocol/client"
import type { OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/client"

import type { StreamableHttpAuthorization } from "./mcp-http-transport.js"
import type { McpOAuthClock } from "./mcp-oauth-clock.js"
import {
  type McpCredentialReference,
  mcpCredentialFailure,
  type McpGrant,
  type McpOAuthVault,
  mcpTokenBundle
} from "./mcp-oauth-grant.js"
import { configuredClient, makeOAuthProvider, registeredClient } from "./mcp-oauth-provider.js"
import type { StoredOAuth, StoredSecrets } from "./mcp-secret-store.js"
import { withOAuthCredential } from "./mcp-secret-update.js"
import { errorMessage, reportBackgroundFailure, requireHttpUrl } from "./mcp-support.js"

const FIRST_RETRY_DELAY_MS = 30_000
const MAX_RETRY_DELAY_MS = 15 * 60_000

const ownsLegacyTokens = (oauth: StoredOAuth | undefined, selfServerId: string): boolean =>
  oauth?.refreshOwner === undefined || oauth.refreshOwner === selfServerId

const legacyExpiry = (oauth: StoredOAuth): number => {
  const expiresIn = oauth.tokens?.expires_in
  if (expiresIn === undefined) return Number.MAX_SAFE_INTEGER
  return (oauth.tokensSavedAt ?? 0) + expiresIn * 1000
}

class McpAuthorizationError extends Error {}

interface OAuthSession {
  readonly isCurrent: () => boolean
  lastToken?: { readonly accessToken: string; readonly expiresAt: number }
  backoff?: { readonly until: number; readonly attempt: number }
}

export interface McpOAuthRuntimeDeps {
  readonly callbackUrl: () => string
  readonly cancelOAuthRetry: (id: string) => void
  readonly clock: McpOAuthClock
  readonly closeConnection: (id: string) => Promise<void>
  readonly connectUpstream: (
    id: string,
    options?: { readonly allowDisabled?: boolean; readonly preserveState?: boolean }
  ) => Promise<unknown>
  readonly hasConnection: (id: string) => boolean
  readonly oauthRetries: Map<string, () => void>
  readonly record: (id: string) => Promise<McpServerRecord>
  readonly refreshGatewayInventories: () => Promise<void>
  readonly replaceSecrets: (
    id: string,
    mutate: (current: StoredSecrets) => StoredSecrets
  ) => Promise<McpServerRecord>
  readonly saveRecord: (
    server: McpServerRecord,
    patch?: Partial<McpServerRecord>
  ) => Promise<McpServerRecord>
  readonly secrets: (server: McpServerRecord) => StoredSecrets
  readonly selfServerId: string
  readonly vault: McpOAuthVault | undefined
  readonly onCredentialChanged: (serverId: string) => void
}

export const makeMcpOAuthRuntime = (deps: McpOAuthRuntimeDeps) => {
  const {
    callbackUrl,
    cancelOAuthRetry,
    clock,
    closeConnection,
    connectUpstream,
    oauthRetries,
    record,
    refreshGatewayInventories,
    replaceSecrets,
    saveRecord,
    secrets,
    selfServerId
  } = deps
  const migrations = new Map<string, Promise<McpCredentialReference | undefined>>()
  const sessions = new Map<string, OAuthSession>()

  const currentSession = (id: string): OAuthSession => {
    const existing = sessions.get(id)
    if (existing !== undefined) return existing
    const session: OAuthSession = { isCurrent: () => sessions.get(id) === session }
    sessions.set(id, session)
    return session
  }

  const requireVault = (): McpOAuthVault => {
    if (deps.vault === undefined) throw new Error("MCP sign-in storage is unavailable")
    return deps.vault
  }

  const oauthProvider = makeOAuthProvider({
    callbackUrl,
    record,
    replaceSecrets,
    secrets,
    saveTokens: (serverId, redirectUrl, tokens) => establishGrant(serverId, redirectUrl, tokens)
  })

  const grantFor = async (
    server: McpServerRecord,
    oauth: StoredOAuth,
    client: OAuthClientInformationMixed
  ): Promise<McpGrant> => {
    const serverUrl = new URL(requireHttpUrl(server.url))
    let discovery = oauth.discoveryState
    if (discovery === undefined) {
      const discovered = await discoverOAuthServerInfo(serverUrl)
      discovery = {
        authorizationServerUrl: discovered.authorizationServerUrl,
        ...(discovered.resourceMetadata === undefined
          ? {}
          : { resourceMetadata: discovered.resourceMetadata }),
        ...(discovered.authorizationServerMetadata === undefined
          ? {}
          : { authorizationServerMetadata: discovered.authorizationServerMetadata })
      }
    }
    const resource = await selectResourceURL(
      serverUrl,
      oauthProvider(server.id),
      discovery.resourceMetadata
    )
    return {
      authorizationServerUrl: discovery.authorizationServerUrl,
      ...(discovery.authorizationServerMetadata === undefined
        ? {}
        : { authorizationServerMetadata: discovery.authorizationServerMetadata }),
      ...(resource === undefined ? {} : { resource }),
      client
    }
  }

  const resetOAuth = (id: string): void => {
    sessions.delete(id)
    cancelOAuthRetry(id)
  }

  const adoptCredential = async (id: string, credential: McpCredentialReference) => {
    await replaceSecrets(id, (value) => withOAuthCredential(value, credential))
    resetOAuth(id)
  }

  const establishGrant = async (
    id: string,
    redirectUrl: string,
    tokens: OAuthTokens
  ): Promise<void> => {
    const vault = requireVault()
    const server = await record(id)
    const oauth = secrets(server).oauth ?? {}
    const client = registeredClient(oauth, redirectUrl)
    if (client === undefined) throw new Error("OAuth client registration is missing")
    const grant = await grantFor(server, oauth, client)
    const credential = await vault.create(
      mcpTokenBundle(requireHttpUrl(server.url), grant, tokens, clock.now())
    )
    await adoptCredential(id, credential)
    deps.onCredentialChanged(id)
  }

  const performMigration = async (id: string): Promise<McpCredentialReference | undefined> => {
    const server = await record(id)
    const oauth = secrets(server).oauth
    const tokens = oauth?.tokens
    if (
      deps.vault === undefined ||
      oauth === undefined ||
      tokens === undefined ||
      (oauth.credential ?? undefined) !== undefined ||
      !ownsLegacyTokens(oauth, selfServerId)
    ) {
      return undefined
    }
    const client = oauth.clientInformation ?? configuredClient(oauth)
    if (client === undefined) return undefined
    try {
      const grant = await grantFor(server, oauth, client)
      const credential = await deps.vault.create({
        ...mcpTokenBundle(requireHttpUrl(server.url), grant, tokens, clock.now()),
        expiresAt: legacyExpiry(oauth)
      })
      await replaceSecrets(id, (value) => ({
        ...value,
        oauth: {
          ...value.oauth,
          ...(value.oauth?.redirectUrl === undefined || configuredClient(value.oauth) !== undefined
            ? {}
            : {
                registrations: {
                  ...value.oauth.registrations,
                  [value.oauth.redirectUrl]: client
                }
              })
        }
      }))
      await adoptCredential(id, credential)
      deps.onCredentialChanged(id)
      return credential
    } catch (cause) {
      reportBackgroundFailure(`Moving the ${server.name} sign-in to shared storage failed`, cause)
      return undefined
    }
  }

  const migrateLegacyGrant = (id: string): Promise<McpCredentialReference | undefined> => {
    const pending = migrations.get(id)
    if (pending !== undefined) return pending
    const migrating = performMigration(id).finally(() => migrations.delete(id))
    migrations.set(id, migrating)
    return migrating
  }

  const markState = async (
    id: string,
    connectionState: "expired" | "needsAuthorization",
    detail: string,
    isCurrent: () => boolean
  ): Promise<void> => {
    const current = await record(id)
    if (!isCurrent()) return
    if (current.connectionState === connectionState && current.detail === detail) return
    await saveRecord(current, {
      connectionState,
      detail,
      ...(connectionState === "needsAuthorization" ? { toolCount: 0 } : {})
    })
    await refreshGatewayInventories()
  }

  const scheduleRetry = (id: string, session: OAuthSession): void => {
    cancelOAuthRetry(id)
    const attempt = (session.backoff?.attempt ?? 0) + 1
    const delay = Math.min(MAX_RETRY_DELAY_MS, FIRST_RETRY_DELAY_MS * 2 ** (attempt - 1))
    session.backoff = { until: clock.now() + delay, attempt }
    oauthRetries.set(
      id,
      clock.setTimeout(() => {
        oauthRetries.delete(id)
        session.backoff = { until: clock.now(), attempt }
        void accessToken(id).catch(() => undefined)
      }, delay)
    )
  }

  const recovered = async (id: string, session: OAuthSession): Promise<void> => {
    if (session.backoff !== undefined) {
      delete session.backoff
      cancelOAuthRetry(id)
    }
    const current = await record(id)
    if (!session.isCurrent() || current.connectionState !== "expired") return
    const connected = deps.hasConnection(id)
    await saveRecord(current, {
      connectionState: connected ? "connected" : "disconnected",
      detail: undefined
    })
    if (current.enabled && !connected) void connectUpstream(id).catch(() => undefined)
    await refreshGatewayInventories()
  }

  const signedOut = async (
    server: McpServerRecord,
    credential: McpCredentialReference,
    detail: string
  ): Promise<McpAuthorizationError> => {
    let cleared = false
    await replaceSecrets(server.id, (value) => {
      if (value.oauth?.credential?.id !== credential.id) return value
      cleared = true
      return { ...value, oauth: { ...value.oauth, credential: null } }
    })
    if (cleared) {
      resetOAuth(server.id)
      await markState(server.id, "needsAuthorization", detail, currentSession(server.id).isCurrent)
      deps.onCredentialChanged(server.id)
    }
    return new McpAuthorizationError(detail)
  }

  const accessToken = async (id: string, rejectedAccessToken?: string): Promise<string> => {
    const server = await record(id)
    const oauth = secrets(server).oauth
    const credential = oauth?.credential ?? (await migrateLegacyGrant(id))
    const session = currentSession(id)
    const { isCurrent, backoff } = session
    const reauthorize = `${server.name} needs authorization. Authorize it in Codevisor's MCP settings.`
    if (credential === undefined || credential === null) {
      const legacy = oauth?.tokens
      if (
        legacy !== undefined &&
        legacy.access_token !== rejectedAccessToken &&
        clock.now() < legacyExpiry(oauth ?? {})
      ) {
        return legacy.access_token
      }
      await markState(id, "needsAuthorization", reauthorize, isCurrent)
      throw new McpAuthorizationError(reauthorize)
    }
    if (backoff !== undefined && clock.now() < backoff.until) {
      const last = session.lastToken
      if (
        last !== undefined &&
        last.accessToken !== rejectedAccessToken &&
        clock.now() < last.expiresAt
      ) {
        return last.accessToken
      }
      throw new McpAuthorizationError(
        `Couldn't renew the ${server.name} sign-in. Codevisor retries automatically.`
      )
    }
    const vault = requireVault()
    try {
      const token = await vault.token(credential, rejectedAccessToken)
      if (!isCurrent()) throw new McpAuthorizationError("MCP sign-in changed while connecting")
      session.lastToken = token
      await recovered(id, session)
      return token.accessToken
    } catch (cause) {
      if (!isCurrent()) throw cause
      const failure = mcpCredentialFailure(cause)
      if (failure === "busy") {
        throw new McpAuthorizationError(
          `The ${server.name} sign-in is being renewed on another of your machines. Try again in a moment.`
        )
      }
      if (failure === "unavailable") {
        scheduleRetry(id, session)
        const detail = `Couldn't renew the ${server.name} sign-in (${errorMessage(cause)}). Codevisor retries automatically.`
        await markState(id, "expired", detail, isCurrent)
        throw new McpAuthorizationError(detail)
      }
      if (failure === "reauthorize") {
        const detail = `The ${server.name} sign-in can't be used on this machine. Authorize it again.`
        await markState(id, "needsAuthorization", detail, isCurrent)
        throw new McpAuthorizationError(detail)
      }
      if (failure === "rejected") {
        await vault
          .revoke(credential)
          .catch((revokeFailure: unknown) =>
            reportBackgroundFailure(`Revoking the ${server.name} sign-in failed`, revokeFailure)
          )
      }
      throw await signedOut(
        server,
        credential,
        `The ${server.name} sign-in expired or was revoked. Authorize it again.`
      )
    }
  }

  const upstreamAuthorization = (id: string): StreamableHttpAuthorization => ({
    accessToken: () => accessToken(id),
    recoverUnauthorized: async (rejectedAccessToken) => {
      try {
        const renewed = await accessToken(id, rejectedAccessToken)
        return renewed === rejectedAccessToken
          ? { retry: false, reason: "The MCP server rejected its renewed sign-in" }
          : { retry: true }
      } catch (cause) {
        return { retry: false, reason: errorMessage(cause) }
      }
    }
  })

  const revokeCredential = async (id: string): Promise<void> => {
    const credential = secrets(await record(id)).oauth?.credential
    resetOAuth(id)
    if (credential == null || deps.vault === undefined) return
    await deps.vault
      .revoke(credential)
      .catch((cause: unknown) =>
        reportBackgroundFailure(`Revoking the MCP ${id} sign-in failed`, cause)
      )
  }

  const hasUsableCredential = async (id: string): Promise<boolean> => {
    const credential = secrets(await record(id)).oauth?.credential
    if (credential == null || deps.vault === undefined) return false
    try {
      await deps.vault.token(credential)
      return true
    } catch {
      return false
    }
  }

  const validateOAuthConnection = async (id: string): Promise<void> => {
    const { isCurrent } = currentSession(id)
    try {
      await connectUpstream(id, { allowDisabled: true, preserveState: true })
    } catch (cause) {
      if (!isCurrent()) return
      await closeConnection(id)
      const current = await record(id)
      if (!isCurrent()) return
      await saveRecord(current, {
        connectionState: "needsAuthorization",
        toolCount: 0,
        detail: undefined
      })
      console.error(`OAuth validation failed for ${current.name}: ${errorMessage(cause)}`)
    }
    await refreshGatewayInventories()
  }

  return {
    resetOAuth,
    hasUsableCredential,
    migrateLegacyGrant,
    oauthProvider,
    revokeCredential,
    upstreamAuthorization,
    validateOAuthConnection
  }
}
