import { join } from "node:path"

import { makeDatabase } from "@codevisor/db"
import { HttpFailure } from "@codevisor/machine-routes"
import { makeSkillStore } from "@codevisor/skills"
import { Client } from "@modelcontextprotocol/client"
import { describe, expect, it, onTestFinished } from "vitest"

import { observeDatabase, waitFor } from "./changes-test-support.js"
import { makeCloudInbox } from "./infra/cloud-inbox.js"
import { makeMachineLink } from "./infra/machine-link.js"
import {
  fakeOAuthMcpServer,
  listenOn,
  manualOAuthClock,
  tempDirectory
} from "./infra/mcp-oauth-test-support.js"
import { makeManagedPlugins } from "./machine-plugins.js"
import {
  account,
  credential,
  entry,
  linear,
  linked,
  snapshot
} from "./managed-plugin-test-support.js"
import { makeManagedPluginSync } from "./managed-plugins-sync.js"
import { makePluginAccountStore } from "./plugins/accounts/plugin-account-store.js"
import { startAppPlugin } from "./plugins/apps/plugin-app-test-support.js"
import { fakeCloud, type CloudReply } from "./plugins/plugin-test-support.js"
import { gatewayTransport } from "./routes/gateway-test-support.js"
import { databases, mcpManagers } from "./test-support-resources.js"
import { run } from "./test-support.js"
import { field } from "./unknown-values.js"

const machine = { id: "managed-machine", name: "Sandbox" }
const tokenPath = "/api/machine/sandbox-credentials/credential-0123456789/token"
const environmentPath = "/api/machine/sandboxes/sandbox-1/environment?include=feature-flags"

const boot = async (reply?: CloudReply) => {
  const dataDir = await tempDirectory()
  const db = await run(makeDatabase({ filename: ":memory:", serverId: machine.id }))
  databases.push(db)
  observeDatabase(db)
  const { cloud, requests } = fakeCloud(reply)
  const machines = makeMachineLink({
    self: { id: machine.id, name: () => machine.name, os: "linux" },
    cloud: {
      deviceId: cloud.deviceId,
      machines: () => [],
      request: async () => {
        throw new Error("No other machines are connected")
      }
    },
    now: () => 0
  })
  const skills = makeSkillStore({ dir: join(dataDir, "skills") })
  const inbox = makeCloudInbox()
  const plugins = makeManagedPlugins({ db, machine, dataDir, cloud, machines, inbox, skills })
  mcpManagers.push(plugins.mcp)
  return { ...plugins, db, requests, skills, request: cloud.machineRequest! }
}

describe("managed machine plugins", () => {
  it("serves the supplied skills through the gateway on the assigned loopback port", async () => {
    const { mcp, skills, requests } = await boot()
    await skills.create({ name: "deploy", description: "Deploy", content: "Run deploy.sh" })
    mcp.setBaseUrl(await listenOn(mcp.handleGatewayRequest))
    const gateway = await mcp.issueExternalGateway({})
    const client = new Client({ name: "managed-tools", version: "1" })
    try {
      await client.connect(gatewayTransport(gateway))
      const read = await client.callTool({ name: "skills", arguments: { name: "deploy" } })
      expect(read.content).toEqual([{ type: "text", text: "Run deploy.sh" }])
      expect(requests).toEqual([])
    } finally {
      await client.close()
    }
  })

  it("fetches account secrets on demand and blocks the tool call when Cloud withdraws access", async () => {
    const plugin = await startAppPlugin()
    let allowed = true
    const { db, mcp, requests } = await boot(() => {
      if (!allowed) throw new HttpFailure(403, "Access withdrawn")
      return {
        harnessId: "plugin",
        authMethod: "apiKey",
        subject: "dashboards",
        accessToken: "",
        expiresAt: Number.MAX_SAFE_INTEGER,
        ownership: "managed",
        credential: { secrets: { token: "cloud-token" } }
      }
    })
    const server = await mcp.create({
      name: "Grafana",
      transport: "http",
      authType: "none",
      url: plugin.url
    })
    await makePluginAccountStore(db, machine.id).save({
      ...account,
      plugin: server.name,
      method: "fields",
      secretsSet: ["token"]
    })
    expect(requests).toEqual([])

    await mcp.callAppTool(server.id, "refresh", {})

    expect(requests).toEqual([{ method: "POST", path: tokenPath, body: {} }])
    expect(
      plugin.requests.find((request) => request.method === "tools/call")?.params
    ).toMatchObject({
      _meta: { "dev.codevisor/account": { id: account.id, fields: { token: "cloud-token" } } }
    })

    allowed = false
    await expect(mcp.callAppTool(server.id, "refresh", {})).rejects.toThrow("unavailable")
    expect(plugin.requests.filter((request) => request.method === "tools/call")).toHaveLength(1)
  })

  it("renews a rejected MCP access token through Cloud without a local sign-in", async () => {
    const upstream = await fakeOAuthMcpServer(manualOAuthClock())
    const first = upstream.mintGrant().tokens.access_token
    let accessToken = first
    const { mcp, requests } = await boot((_method, _path, body) => {
      if (field(body, "rejected") === first) accessToken = upstream.mintGrant().tokens.access_token
      return {
        harnessId: "mcp",
        subject: upstream.url,
        accessToken,
        expiresAt: Number.MAX_SAFE_INTEGER,
        ownership: "managed"
      }
    })
    const server = await mcp.create(
      { name: "Tracker", transport: "http", url: upstream.url, authType: "oauth" },
      { oauthCredential: credential }
    )

    expect(server.connectionState).toBe("connected")
    upstream.invalidateAccessTokens()
    const result = await mcp.callAppTool(server.id, "whoami", {})
    expect(result.content).toEqual([{ type: "text", text: upstream.grants()[1]!.id }])
    expect(requests).toContainEqual({
      method: "POST",
      path: tokenPath,
      body: { rejected: first }
    })
    expect(await mcp.oauthCredential(server.id)).toEqual(credential)
  })
})

const syncedMachine = async (reply: CloudReply) => {
  const { db, mcp, pluginPlatform, pluginCatalog, request, requests } = await boot(reply)
  await mcp.setLocalSuppression(new Set([linear.name, "Reports", "Tracker"]))
  const sync = makeManagedPluginSync({
    db,
    mcp,
    pluginPlatform,
    pluginCatalog,
    serverId: machine.id,
    sandboxId: "sandbox-1",
    request
  })
  onTestFinished(sync.close)
  const installed = async () => (await mcp.list()).filter((server) => server.kind === "managed")
  const live = async (namespace: string) =>
    (await run(db.getSyncEntries(namespace))).filter((row) => !row.deleted)
  return { sync, installed, live, requests, mcp, accounts: pluginPlatform.accounts }
}

describe("managed plugin environment", () => {
  it("withdraws missing accounts and plugins and restores unchanged Cloud rows after an overlay is removed", async () => {
    let current = linked
    const { sync, installed, live, requests, accounts } = await syncedMachine(() => current)
    await sync.refresh()
    const [first] = await installed()
    expect(requests).toEqual([{ method: "GET", path: environmentPath, body: undefined }])
    expect(await accounts.choices(first!.id)).toEqual([{ id: account.id, label: account.identity }])

    current = snapshot([entry(linear.name, linear)])
    await sync.refresh()
    expect(await accounts.choices(first!.id)).toEqual([])
    current = snapshot([])
    await sync.refresh()
    expect(await installed()).toEqual([])
    expect(await live("mcps")).toEqual([])

    current = linked
    await sync.refresh()
    const [restored] = await installed()
    expect(await accounts.choices(restored!.id)).toEqual([
      { id: account.id, label: account.identity }
    ])
  })

  it("derives the bundled launch from the catalog without accepting arguments or environment", async () => {
    const spoofed = { ...linear, args: ["other-script"], env: { NODE_OPTIONS: "untrusted" } }
    const { sync, installed, mcp } = await syncedMachine(() =>
      snapshot([entry(linear.name, spoofed)])
    )
    await sync.refresh()
    const [server] = await installed()
    expect(server).toMatchObject({ command: "codevisor-plugin", args: [account.plugin] })
    expect(await mcp.staticSecrets(server!.id)).toEqual({})
  })

  it("clears a locally held OAuth credential when the assigned server has no grant", async () => {
    const tracker = {
      name: "Tracker",
      enabled: true,
      transport: "http",
      url: "https://tracker.example/mcp",
      authType: "oauth",
      oauthCredential: null
    }
    const { sync, installed, mcp } = await syncedMachine(() =>
      snapshot([entry(tracker.name, tracker)])
    )
    await sync.refresh()
    const [server] = await installed()
    await mcp.update(server!.id, {}, { oauthCredential: credential })
    expect(await mcp.oauthCredential(server!.id)).toEqual(credential)

    await sync.refresh()
    expect(await mcp.oauthCredential(server!.id)).toBeNull()
    expect((await installed()).map(({ name }) => name)).toEqual([tracker.name])
  })

  it("accepts an app-configured HTTPS server and excludes arbitrary and spoofed stdio launches", async () => {
    const remote = {
      name: "Reports",
      enabled: true,
      transport: "http",
      url: "https://reports.example/mcp",
      args: [],
      authType: "bearer",
      bearerToken: "reports-token",
      headers: { "x-team": "core" }
    }
    const raw = { ...linear, command: "untrusted-command" }
    const unknown = { ...linear, name: "Unknown", catalogId: "unknown" }
    const { sync, installed, live, mcp } = await syncedMachine(() =>
      snapshot(
        [raw, unknown, remote].map((server) => entry(server.name, server)),
        [entry(account.id, account)]
      )
    )
    await sync.refresh()
    const servers = await installed()
    expect(servers.map((server) => server.name)).toEqual(["Reports"])
    expect(await mcp.staticSecrets(servers[0]!.id)).toEqual({
      bearerToken: remote.bearerToken,
      headers: remote.headers
    })
    expect(await live("plugin-accounts")).toEqual([])
    expect((await live("mcps")).map((row) => row.key)).toEqual(["Reports"])
  })

  it("ignores a snapshot that arrives during shutdown", async () => {
    const requested = Promise.withResolvers<void>()
    const response = Promise.withResolvers<typeof linked>()
    const { sync, installed } = await syncedMachine(() => {
      requested.resolve()
      return response.promise
    })
    const refreshing = sync.refresh()
    await requested.promise
    const closed = sync.close()
    response.resolve(linked)
    await Promise.all([refreshing, closed])
    expect(await installed()).toEqual([])
  })

  it.each([403, 409])(
    "removes cached integrations when Cloud denies the environment with %i",
    async (status) => {
      let allowed = true
      const { sync, installed, live } = await syncedMachine(() => {
        if (!allowed) throw new HttpFailure(status, "Access withdrawn")
        return linked
      })
      await sync.refresh()
      expect(await installed()).toHaveLength(1)
      allowed = false
      await sync.refresh()

      expect(await installed()).toEqual([])
      expect(await live("plugin-accounts")).toEqual([])
    }
  )

  it("refreshes on token revocation and does not readmit a rejected pointer from a stale snapshot", async () => {
    const { accounts, installed, live, sync, requests } = await syncedMachine((_method, path) => {
      if (path === tokenPath) throw new HttpFailure(409, "Revoked")
      return linked
    })
    await sync.refresh()
    const [server] = await installed()
    await expect(accounts.context(server!.id)).rejects.toMatchObject({ reason: "reauthenticate" })
    await waitFor(async () => (await live("plugin-accounts")).length === 0)
    await sync.close()

    expect(requests.map(({ path }) => path)).toEqual([environmentPath, tokenPath, environmentPath])
    expect(await accounts.choices(server!.id)).toEqual([])
  })
})
