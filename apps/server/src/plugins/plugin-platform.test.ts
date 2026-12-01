import type { SyncEntryRecord } from "@codevisor/sync"
import { describe, expect, it } from "vitest"

import type { CloudInbox, InboxOAuthCallback, InboxOAuthHandler } from "../infra/cloud-inbox.js"
import { fakeOAuthProvider, routeGoogleTo } from "./accounts/plugin-oauth-test-support.js"
import { savePluginRow } from "./events/plugin-events-test-support.js"
import { makePluginCatalog } from "./plugin-catalog.js"
import { makePluginPlatform } from "./plugin-platform.js"
import {
  fakeCloud,
  localBaseUrl,
  pluginServices,
  withoutAccountChecks,
  type CloudReply
} from "./plugin-test-support.js"

const capturingInbox = () => {
  let deliver: InboxOAuthHandler | undefined
  const inbox: CloudInbox = {
    receive: async () => ({}),
    onWebhook: () => () => undefined,
    onOAuth: (handler) => {
      deliver = handler
      return () => undefined
    }
  }
  return { inbox, deliver: (callback: InboxOAuthCallback) => deliver!(callback) }
}

const linkedPlatform = async (reply?: CloudReply, inbox?: CloudInbox) => {
  const { cloud, requests } = fakeCloud(reply)
  const started = withoutAccountChecks(
    await pluginServices({ cloud, ...(inbox === undefined ? {} : { inbox }) })
  )
  const gmail = await savePluginRow(started.services.db, "Gmail", {
    catalogId: "dev.codevisor/gmail",
    enabled: false
  })
  const startGmail = () =>
    started.platform.accounts.startOAuth(gmail.id, {
      values: { clientId: "client-1", clientSecret: "client-secret" }
    })
  return { ...started, gmail, requests, startGmail }
}

describe("plugin platform", () => {
  it("signs accounts in through the machine's own callback even when linked to the cloud", async () => {
    const platform = await linkedPlatform()
    const provider = await fakeOAuthProvider()
    routeGoogleTo(provider.url)

    const started = await platform.startGmail()
    const grant = provider.authorize(started.authorizationUrl)
    await platform.platform.accounts.completeOAuth(grant.state, grant.code)

    expect(new URL(started.authorizationUrl).searchParams.get("redirect_uri")).toBe(
      new URL("/v1/plugins/oauth/callback", localBaseUrl).toString()
    )
    expect(platform.requests).toEqual([])
    expect(await platform.platform.accounts.list(platform.gmail.id)).toEqual([
      expect.objectContaining({ identity: "dana@example.com", method: "oauth2" })
    ])
  })

  it("finishes the sign-in a relayed callback belongs to, and reports ones it doesn't know", async () => {
    const relayed = capturingInbox()
    const platform = await linkedPlatform(undefined, relayed.inbox)
    const provider = await fakeOAuthProvider()
    routeGoogleTo(provider.url)
    const grant = provider.authorize((await platform.startGmail()).authorizationUrl)

    const stray = await relayed.deliver({ state: "unknown-server.state", code: "stray" })
    const finished = await relayed.deliver({ state: grant.state, code: grant.code })

    expect([stray.ok, finished]).toEqual([false, { ok: true }])
    expect(await platform.platform.accounts.list(platform.gmail.id)).toEqual([
      expect.objectContaining({ identity: "dana@example.com" })
    ])
  })

  it("asks the cloud for a managed OAuth client and its token exchanges", async () => {
    const { cloud, requests } = fakeCloud((method) =>
      method === "GET" ? { clientId: "github-client" } : { access_token: "gho_1" }
    )
    const linked = await pluginServices({ cloud })

    const client = await linked.platform.mcpOAuth.managedOAuth!.client("github")
    const tokens = await linked.platform.mcpOAuth.managedOAuth!.exchange(
      "github",
      "https://github.com/login/oauth/access_token",
      "grant_type=authorization_code"
    )

    expect([client, tokens]).toEqual([
      { clientId: "github-client", cloudCallback: false },
      { access_token: "gho_1" }
    ])
    expect(requests).toEqual([
      {
        method: "GET",
        path: "/api/machine/oauth-clients/github",
        body: undefined
      },
      {
        method: "POST",
        path: "/api/machine/oauth-clients/github/token",
        body: {
          tokenUrl: "https://github.com/login/oauth/access_token",
          form: "grant_type=authorization_code"
        }
      }
    ])
  })

  it("needs a linked cloud and a client id back for managed OAuth clients", async () => {
    const local = await pluginServices()
    const empty = await linkedPlatform(() => ({}))

    await expect(local.platform.mcpOAuth.managedOAuth!.client("github")).rejects.toThrow(
      "Sign in to Codevisor to connect this plugin"
    )
    await expect(empty.platform.mcpOAuth.managedOAuth!.client("github")).rejects.toThrow(
      "The cloud didn't return an OAuth client"
    )
  })

  it("tells listeners about saved accounts until they unsubscribe", async () => {
    const started = withoutAccountChecks(await pluginServices())
    const grafana = await savePluginRow(started.services.db, "Grafana", {
      catalogId: "dev.codevisor/grafana",
      enabled: false
    })
    const heard: Array<ReadonlyArray<SyncEntryRecord>> = []
    const stop = started.platform.onAccountsChanged((entries) => heard.push(entries))
    const values = { url: "https://grafana.example.com", token: "glsa_secret" }

    const saved = await started.platform.accounts.saveFields(grafana.id, { values })
    stop()
    await started.platform.accounts.saveFields(grafana.id, { values }, saved.id)

    expect(heard).toEqual([[expect.objectContaining({ key: saved.id, deleted: false })]])
  })

  it("lets removal listeners use an account before it goes, even when one of them fails", async () => {
    const started = withoutAccountChecks(await pluginServices())
    const grafana = await savePluginRow(started.services.db, "Grafana", {
      catalogId: "dev.codevisor/grafana",
      enabled: false
    })
    const values = { url: "https://grafana.example.com", token: "glsa_secret" }
    const first = await started.platform.accounts.saveFields(grafana.id, { values })
    const second = await started.platform.accounts.saveFields(grafana.id, { values })
    const heard: Array<string> = []
    const stop = started.platform.onAccountRemoving(async (serverId, accountId) => {
      const context = await started.platform.accounts.context(serverId, accountId)
      heard.push(`${accountId} ${String(context?.fields.token)}`)
    })
    started.platform.onAccountRemoving(() => Promise.reject(new Error("plugin offline")))

    await started.platform.accounts.remove(grafana.id, first.id)
    stop()
    await started.platform.accounts.remove(grafana.id, second.id)

    expect(heard).toEqual([`${first.id} glsa_secret`])
    expect(await started.platform.accounts.list(grafana.id)).toEqual([])
  })

  it("reports no accounts for plugins it can't look up", async () => {
    const attached = await pluginServices()
    const detached = makePluginPlatform({
      db: attached.services.db,
      serverId: "server-a",
      vault: attached.vault,
      catalog: makePluginCatalog({ dev: false, execPath: process.execPath }),
      cloud: undefined,
      inbox: undefined,
      localBaseUrl
    })

    expect(await detached.accountSource.list("server-1")).toEqual([])
    expect(await detached.accountSource.meta("server-1")).toBeUndefined()
    await expect(detached.accounts.list("server-1")).rejects.toMatchObject({ status: 501 })
    expect(await attached.platform.accountSource.list("missing")).toEqual([])
    expect(await attached.platform.accountSource.meta("missing")).toBeUndefined()
    expect(detached.deviceId()).toBeUndefined()
  })
})
