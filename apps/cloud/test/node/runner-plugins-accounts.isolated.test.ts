import type { SharedTokenBundle } from "@codevisor/harness-manager/sign-ins"
import { expect, it, vi } from "vitest"
import { z } from "zod"

import { enabledPlugins } from "../../src/sandboxes/runner-plugins-catalog.ts"
import { withPluginClient } from "../../src/sandboxes/runner-plugins-mcp.ts"
import { sandboxServices } from "../../src/sandboxes/services.ts"
import { fal, setupPlugins, tokenServer } from "./runner-plugins-test-support.ts"

vi.mock("../../src/generated/plugin-catalog.json", () => {
  const origin = "https://tools.example/"
  const remote = (name: string, accounts: unknown) => ({
    name,
    remotes: [{ type: "streamable-http", url: origin + name }],
    _meta: { "dev.codevisor/plugin": { accounts } }
  })
  const fields = remote("test/fields", {
    label: "Workspace",
    fields: [
      { key: "team", label: "Team", type: "string", required: true },
      { key: "apiKey", label: "API key", type: "secret", required: true }
    ]
  })
  const oauth = remote("test/oauth", {
    label: "Profile",
    fields: [],
    oauth: {
      provider: "example",
      authorizeUrl: "https://signin.fal.example/authorize",
      tokenUrl: "https://signin.fal.example/token",
      scopes: ["read"],
      client: "installed"
    }
  })
  return { default: { firstParty: [fields, oauth], popular: { servers: [] } } }
})

const server = (catalogId: string) => ({
  name: "Search",
  enabled: true,
  authType: "none",
  transport: "http",
  catalogId,
  url: "https://tools.example/" + catalogId
})

const fields = server("test/fields")
const oauth = server("test/oauth")
const call = (plugin: string, account?: string) => ({
  action: "call",
  plugin,
  tool: "models.search",
  arguments: { query: "video", ...(account && { account }) }
})

const fieldGrant = (apiKey: string): SharedTokenBundle => ({
  harnessId: "plugin",
  authMethod: "apiKey",
  subject: "fields",
  accessToken: "",
  credential: { secrets: { apiKey } },
  expiresAt: Number.MAX_SAFE_INTEGER,
  ownership: "managed"
})

const metadata = {
  issuer: tokenServer,
  authorization_endpoint: tokenServer + "/authorize",
  token_endpoint: tokenServer + "/token",
  response_types_supported: ["code"]
}

const oauthGrant: SharedTokenBundle = {
  harnessId: "plugin",
  subject: "test@example.org",
  accessToken: "expired-access",
  refreshToken: "private-refresh",
  expiresAt: 0,
  ownership: "managed",
  credential: {
    authorizationServerUrl: tokenServer,
    authorizationServerMetadata: metadata,
    client: { client_id: "plugin-client", client_secret: "private-client-secret" },
    secrets: {}
  }
}

const setupAccounts = async () => {
  const world = await setupPlugins()
  await world.consent()
  const { vault, write } = world
  const personal = {
    id: "personal",
    plugin: fields.catalogId,
    label: "Personal",
    method: "fields",
    status: "ok",
    createdAt: "2026-01-01",
    values: { team: "red" },
    secretsSet: ["apiKey"],
    credential: vault.seed(fieldGrant("personal-secret"))
  }
  const work = {
    ...personal,
    id: "work",
    label: "Work",
    createdAt: "2026-02-01",
    values: { team: "blue" },
    credential: vault.seed(fieldGrant("work-secret"))
  }
  const profile = {
    id: "profile",
    plugin: oauth.catalogId,
    identity: oauthGrant.subject,
    method: "oauth2",
    status: "ok",
    createdAt: "2026-01-01",
    values: {},
    secretsSet: [],
    credential: vault.seed(oauthGrant)
  }
  const save = (account: { id: string }) => write(account.id, account, "plugin-accounts")
  return { ...world, save, personal, work, profile }
}

it("selects synced accounts with the server's account argument and sends secrets only in MCP metadata", async () => {
  const { write, save, work, personal, describe, send, upstream, vault } = await setupAccounts()
  await write("Search", fields)
  await save(work)
  await save(personal)
  const found = await describe("Search")
  expect(found).toMatchObject({
    auth: "fields",
    accounts: ["Personal", "Work"],
    connectionState: "connected",
    tools: [{ inputSchema: { properties: { account: { enum: ["Personal", "Work"] } } } }]
  })
  expect(JSON.stringify(found)).not.toMatch(/secret|apiKey|credential|blue|https:/)
  expect(vault.actions).toEqual([])
  await expect(send(call(found.id, "Other"))).rejects.toMatchObject({ status: 400 })
  expect(upstream.calls).toHaveLength(0)
  expect(vault.actions).toEqual([])

  const result = await send(call(found.id, "Work"))
  expect(result).toEqual({ content: [{ type: "text", text: "model returned" }] })
  await send(call(found.id))
  expect(upstream.calls).toMatchObject([
    {
      auth: null,
      params: {
        _meta: {
          "dev.codevisor/account": { id: "work", fields: { team: "blue", apiKey: "work-secret" } }
        }
      }
    },
    {
      auth: null,
      params: {
        _meta: {
          "dev.codevisor/account": {
            id: "personal",
            fields: { team: "red", apiKey: "personal-secret" }
          }
        }
      }
    }
  ])
  const sent = z.object({ arguments: z.unknown() }).parse(upstream.calls[0]?.params)
  expect(sent.arguments).toEqual({ query: "video" })
  expect(
    JSON.stringify(upstream.requests.filter(({ method }) => method !== "tools/call"))
  ).not.toContain("secret")
  upstream.settings.text = "Reflected work-secret"
  await expect(send(call(found.id, "Work"))).rejects.toMatchObject({
    status: 502,
    message: expect.not.stringContaining("work-secret")
  })
})

it("refuses a stale account choice instead of silently using the remaining account", async () => {
  const { write, save, work, personal, describe, send, upstream, vault } = await setupAccounts()
  await write("Search", fields)
  await save(work)
  await save(personal)
  const found = await describe("Search")
  expect(found.accounts).toEqual(["Personal", "Work"])

  await write(work.id, null, "plugin-accounts", true)
  await expect(send(call(found.id, "Work"))).rejects.toMatchObject({ status: 400 })
  await write(personal.id, { ...personal, status: "reauthorize" }, "plugin-accounts")
  await expect(send(call(found.id))).rejects.toMatchObject({ status: 409 })
  expect(upstream.calls).toEqual([])
  expect(vault.actions).toEqual([])
})

it("refreshes an installed OAuth2 client under the lease and keeps the client and refresh secrets out of MCP", async () => {
  const { write, save, profile, describe, send, upstream, vault } = await setupAccounts()
  await write("Search", oauth)
  await save(profile)
  const found = await describe("Search")
  expect(found).toMatchObject({
    auth: "oauth2",
    accounts: [profile.identity],
    connectionState: "connected"
  })
  await send(call(found.id))
  expect(upstream.refresh[0]?.get("refresh_token")).toBe("private-refresh")
  expect(vault.read(profile.credential)).toMatchObject({
    harnessId: "plugin",
    accessToken: "renewed-access",
    refreshToken: "rotated-refresh"
  })
  expect(upstream.calls).toMatchObject([
    {
      auth: null,
      params: {
        _meta: {
          "dev.codevisor/account": {
            id: "profile",
            accessToken: "renewed-access",
            identity: profile.identity,
            fields: {}
          }
        }
      }
    }
  ])
  expect(JSON.stringify(upstream.requests)).not.toMatch(
    /private|rotated-refresh|expired-access|credential/
  )
  upstream.settings.text = "renewed-access"
  await expect(send(call(found.id))).rejects.toMatchObject({ status: 502 })
  expect(upstream.refresh).toHaveLength(1)
})

it("never lends plugin credentials to a changed endpoint or a different catalog entry", async () => {
  const { write, save, profile, describe, send, upstream, vault } = await setupAccounts()
  await save(profile)
  for (const url of [
    "https://other.example/test/oauth",
    oauth.url + "/other",
    oauth.url + "?route=other"
  ]) {
    await write("Search", { ...oauth, url })
    const found = await describe("Search")
    expect(found).toMatchObject({ connectionState: "needsAuthorization", tools: [] })
    await expect(send(call(found.id))).rejects.toMatchObject({ status: 409 })
  }
  await write("Search", fields)
  expect(await describe("Search")).toMatchObject({
    connectionState: "needsAuthorization",
    accounts: []
  })
  expect(vault.actions).toEqual([])
  expect(upstream.fetchImpl).not.toHaveBeenCalled()
})

it("rejects incompatible credentials before refresh or tool invocation", async () => {
  const { write, profile, personal, describe, send, upstream, vault } = await setupAccounts()
  await write("Search", oauth)
  const { id } = await describe("Search")
  const otherIssuer = {
    ...oauthGrant,
    credential: {
      ...oauthGrant.credential,
      authorizationServerMetadata: { ...metadata, token_endpoint: "https://other.example/token" }
    }
  }
  for (const credential of [
    fal.oauthCredential,
    personal.credential,
    vault.seed({ ...oauthGrant, ownership: "external" }),
    vault.seed({ ...oauthGrant, subject: "someone-else" }),
    vault.seed(otherIssuer)
  ]) {
    await write(profile.id, { ...profile, credential }, "plugin-accounts")
    await expect(send(call(id))).rejects.toMatchObject({ status: 409 })
  }
  expect(vault.actions).toEqual(["read", "read", "read", "read", "read"])
  expect(upstream.refresh).toHaveLength(0)
  expect(upstream.calls).toHaveLength(0)
})

it("opens an account-scoped events connection without tools/list and guards notifications", async () => {
  const { write, save, work, personal, environment, env, access, upstream } = await setupAccounts()
  await write("Search", fields)
  await save(work)
  await save(personal)
  const [plugin] = await enabledPlugins(environment, access.userId, access.deviceId)
  const connect = (id: string) =>
    withPluginClient(
      env,
      sandboxServices(env),
      access.userId,
      plugin!,
      id,
      new AbortController().signal,
      async ({ client, meta, check }) => {
        expect(() => check({ data: "work-secret" })).toThrow("protected credentials")
        return client.request(
          { method: "events/list", params: { ...(meta && { _meta: meta }) } },
          z.looseObject({})
        )
      }
    )
  await expect(connect("missing")).rejects.toThrow()
  expect(upstream.requests).toEqual([])
  expect(await connect(work.id)).toMatchObject({ events: [{ name: "model.updated" }] })
  expect(upstream.requests.find(({ method }) => method === "initialize")?.params).toMatchObject({
    capabilities: { extensions: { "io.modelcontextprotocol/events": {} } }
  })
  expect(upstream.requests.some(({ method }) => method === "tools/list")).toBe(false)
  expect(upstream.requests.find(({ method }) => method === "events/list")?.params).toMatchObject({
    _meta: { "dev.codevisor/account": { id: "work", fields: { apiKey: "work-secret" } } }
  })
})
