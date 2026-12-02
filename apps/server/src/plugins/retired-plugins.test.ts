import type { McpServerLifecycleChange } from "@codevisor/mcp"
import { describe, expect, it } from "vitest"

import { run } from "../test-support.js"
import { makePluginAccountStore } from "./accounts/plugin-account-store.js"
import { savePluginRow } from "./events/plugin-events-test-support.js"
import { pluginServices } from "./plugin-test-support.js"
import { removeRetiredPlugins } from "./retired-plugins.js"

const oauthGmail = "dev.codevisor/gmail"
const appPasswordGmail = "dev.codevisor/gmail-imap"

const withBothGmails = async () => {
  const started = await pluginServices()
  const { db } = started.services
  const store = makePluginAccountStore(db, "server-a")
  const project = await run(db.createProject({ folderPath: "/tmp/retired-plugins" }))
  const session = await run(db.createSession({ projectId: project.id, harnessId: "codex" }))

  const install = async (catalogId: string, accountIds: ReadonlyArray<string>) => {
    const server = await savePluginRow(db, catalogId, { catalogId, enabled: false })
    const credentials = []
    for (const id of accountIds) {
      const credential = await started.vault.create({
        harnessId: "plugin",
        authMethod: "apiKey",
        subject: id,
        accessToken: "",
        expiresAt: Number.MAX_SAFE_INTEGER,
        ownership: "managed",
        credential: { secrets: { token: `${id}-secret` } }
      })
      await store.save({
        id,
        plugin: catalogId,
        method: "fields",
        values: {},
        secretsSet: ["token"],
        status: "ok",
        createdAt: "2026-11-30T09:00:00.000Z",
        credential
      })
      credentials.push(credential)
    }
    const subscription = await run(
      db.createPluginEventSubscription({
        sessionId: session.id,
        serverId: server.id,
        ...(accountIds[0] === undefined ? {} : { accountId: accountIds[0] }),
        eventName: "message.received",
        arguments: {},
        explained: "every new email",
        once: false,
        createdBy: "agent"
      })
    )
    await run(
      db.recordPluginEvent({
        serverId: server.id,
        accountId: accountIds[0] ?? "",
        eventName: "message.received",
        sourceEventId: "m1",
        occurredAt: "2026-11-30T09:00:00.000Z",
        data: { subject: "hi" }
      })
    )
    const cursorKey = JSON.stringify([server.id, accountIds[0], "message.received", "{}"])
    await run(db.savePluginEventCursor(cursorKey, "41"))
    return { server, credentials, subscription, cursorKey }
  }

  return { ...started, db, store, install }
}

describe("retired plugins", () => {
  it("removes an installed OAuth Gmail with all its data, reporting its deleted subscriptions, and leaves the app-password Gmail alone", async () => {
    const fixture = await withBothGmails()
    const { db, store, vault, mcp, platform } = fixture
    const retired = await fixture.install(oauthGmail, ["oauth-account"])
    await store.save({
      id: "second-account",
      plugin: oauthGmail,
      method: "oauth2",
      values: {},
      secretsSet: [],
      status: "ok",
      createdAt: "2026-11-30T09:00:00.000Z"
    })
    const kept = await fixture.install(appPasswordGmail, ["imap-account"])
    const signedOut: Array<[string, string]> = []
    platform.onAccountRemoving(async (serverId, accountId) => {
      signedOut.push([serverId, accountId])
    })
    const lifecycle: Array<McpServerLifecycleChange> = []
    mcp.subscribeServerLifecycle((change) => lifecycle.push(change))

    await removeRetiredPlugins({
      mcp,
      accounts: platform.accounts,
      catalog: { entry: () => undefined }
    })

    expect((await mcp.list()).filter((server) => server.catalogId?.includes("gmail"))).toEqual([
      expect.objectContaining({ id: kept.server.id, catalogId: appPasswordGmail })
    ])
    expect(await store.list(oauthGmail)).toEqual([])
    expect((await store.list(appPasswordGmail)).map((account) => account.id)).toEqual([
      "imap-account"
    ])
    await expect(vault.token(retired.credentials[0]!)).rejects.toThrow()
    expect((await vault.token(kept.credentials[0]!)).credential?.secrets).toEqual({
      token: "imap-account-secret"
    })
    expect(signedOut).toEqual([
      [retired.server.id, "oauth-account"],
      [retired.server.id, "second-account"]
    ])
    expect((await run(db.listPluginEventSubscriptions())).map((sub) => sub.id)).toEqual([
      kept.subscription.id
    ])
    expect(lifecycle).toEqual([
      {
        kind: "removed",
        server: { id: retired.server.id, name: retired.server.name },
        subscriptions: [retired.subscription]
      }
    ])
    expect(await run(db.recentPluginEvents(retired.server.id, "message.received", 10))).toEqual([])
    expect(await run(db.recentPluginEvents(kept.server.id, "message.received", 10))).toHaveLength(1)
    expect(await run(db.pluginEventCursor(retired.cursorKey))).toBeUndefined()
    expect(await run(db.pluginEventCursor(kept.cursorKey))).toBe("41")
  })

  it("removes a retired plugin's synced accounts when no machine has it installed", async () => {
    const fixture = await withBothGmails()
    const retired = await fixture.install(oauthGmail, ["oauth-account"])
    await fixture.mcp.remove(retired.server.id)

    await removeRetiredPlugins({
      mcp: fixture.mcp,
      accounts: fixture.platform.accounts,
      catalog: { entry: () => undefined }
    })

    expect(await fixture.store.list(oauthGmail)).toEqual([])
    await expect(fixture.vault.token(retired.credentials[0]!)).rejects.toThrow()
  })

  it("keeps a retired plugin that the catalog offers again", async () => {
    const fixture = await withBothGmails()
    const installed = await fixture.install(oauthGmail, ["oauth-account"])

    await removeRetiredPlugins({
      mcp: fixture.mcp,
      accounts: fixture.platform.accounts,
      catalog: fixture.services.pluginCatalog
    })

    expect((await fixture.mcp.list()).map((server) => server.id)).toContain(installed.server.id)
    expect(await fixture.store.list(oauthGmail)).toHaveLength(1)
  })
})
