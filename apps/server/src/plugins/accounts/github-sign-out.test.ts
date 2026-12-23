import { describe, expect, it } from "vitest"

import { jsonRequest } from "../../test-support.js"
import { savePluginRow } from "../events/plugin-events-test-support.js"
import {
  fakeCloud,
  startPluginApp,
  withoutAccountChecks,
  type CloudReply
} from "../plugin-test-support.js"
import { makePluginAccountStore } from "./plugin-account-store.js"

const plugin = "dev.codevisor/github"
const fixture = async (reply: CloudReply) => {
  const { cloud, requests } = fakeCloud(reply)
  const app = withoutAccountChecks(await startPluginApp({ cloud }))
  const github = await savePluginRow(app.services.db, "GitHub", {
    catalogId: plugin,
    enabled: false
  })
  const store = makePluginAccountStore(app.services.db, "server-a")
  const save = async (id: string, managedClient = "github-plugin") => {
    const credential = await app.vault.create({
      harnessId: "plugin",
      subject: id,
      accessToken: "user-" + id,
      ownership: "managed",
      expiresAt: Number.MAX_SAFE_INTEGER,
      credential: { managedClient }
    })
    await store.save({
      id,
      plugin,
      identity: id,
      credential,
      method: "oauth2",
      values: {},
      secretsSet: [],
      status: "ok",
      createdAt: "2026-01-01"
    })
    return credential
  }
  const remove = async (id: string, query = "?uninstallPersonalGitHub=true") =>
    jsonRequest(app.server, `/v1/plugins/${github.id}/accounts/${id}${query}`, { method: "DELETE" })
  return { app, store, requests, save, remove }
}

describe("GitHub sign out", () => {
  it("uses only the selected login's credential before revoking it and keeps other logins", async () => {
    const { app, store, requests, save, remove } = await fixture(() => ({ outcome: "uninstalled" }))
    const credential = await save("alice")
    await save("bob")
    const result = await remove("alice")
    expect(result.body).toEqual({ removed: true, personalGitHubInstallation: "uninstalled" })
    expect(requests).toEqual([
      {
        method: "POST",
        path: "/api/machine/oauth-clients/github-plugin/uninstall-personal",
        body: { accessToken: "user-alice" }
      }
    ])
    expect((await store.list(plugin)).map((account) => account.id)).toEqual(["bob"])
    await expect(app.vault.token(credential)).rejects.toThrow()
  })
  it("still signs out and reports an unconfirmed uninstall when the cloud is offline", async () => {
    const { store, save, remove } = await fixture(() => {
      throw new Error("offline")
    })
    await save("alice")
    const result = await remove("alice")
    expect(result.body).toEqual({ removed: true, personalGitHubInstallation: "unconfirmed" })
    expect(await store.list(plugin)).toEqual([])
  })
  it("never sends unrelated credentials or uninstalls during legacy removal or plugin cleanup", async () => {
    const { app, store, requests, save, remove } = await fixture(() => ({ outcome: "uninstalled" }))
    await save("alice", "github")
    await save("bob")
    await save("carol")
    expect((await remove("alice")).body).toEqual({
      removed: true,
      personalGitHubInstallation: "unconfirmed"
    })
    expect((await remove("bob", "")).body).toEqual({ removed: true })
    await app.platform.accounts.removePlugin(plugin)
    expect(await store.list(plugin)).toEqual([])
    expect(requests).toEqual([])
  })
})
