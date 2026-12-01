import { describe, expect, it } from "vitest"

import { type AccountCheckConnections, checkPluginAccount } from "./plugin-account-check.js"

const plugin = { id: "slack-1", name: "Slack" }
const account = { id: "acct-1", fields: { token: "t" } }

const pluginReplying = (reply: () => Promise<Record<string, unknown>>) => {
  const sent: Array<unknown> = []
  const connect: AccountCheckConnections = async () => ({
    request: async (method, params, options) => {
      sent.push({ method, params, options })
      return reply()
    }
  })
  return { connect, sent }
}

const offline: AccountCheckConnections = async () => {
  throw new Error("not connected")
}

const protocolError = (code: number, message: string, data?: unknown) =>
  Object.assign(new Error(message), { code, data })

describe("plugin account checks", () => {
  it("sends the unsaved account to the plugin and keeps the name it returns", async () => {
    const { connect, sent } = pluginReplying(async () => ({
      identity: "@dana · acme",
      label: "Acme",
      extra: 1
    }))

    expect(await checkPluginAccount(connect, plugin, account)).toEqual({
      identity: "@dana · acme",
      label: "Acme"
    })
    expect(sent).toEqual([
      {
        method: "codevisor/account/check",
        params: {},
        options: { meta: { "dev.codevisor/account": account }, timeoutMs: 20_000 }
      }
    ])
  })

  it("keeps the route keys a plugin returns, dropping anything that isn't a key", async () => {
    const { connect } = pluginReplying(async () => ({ routeKeys: ["101", "", 7, "202"] }))
    const malformed = pluginReplying(async () => ({ routeKeys: "101" }))

    expect(await checkPluginAccount(connect, plugin, account)).toEqual({
      routeKeys: ["101", "202"]
    })
    expect(await checkPluginAccount(malformed.connect, plugin, account)).toEqual({})
  })

  it("turns the plugin's rejection into a 400 with its reason", async () => {
    const { connect } = pluginReplying(async () => {
      throw protocolError(-32602, "That's the bot token")
    })

    await expect(checkPluginAccount(connect, plugin, account)).rejects.toMatchObject({
      status: 400,
      message: "That's the bot token"
    })
  })

  it("names the field the plugin rejected so setup can return to it", async () => {
    const { connect } = pluginReplying(async () => {
      throw protocolError(-32602, "That's the bot token", { field: "userToken" })
    })

    await expect(checkPluginAccount(connect, plugin, account)).rejects.toMatchObject({
      status: 400,
      message: "That's the bot token",
      code: "accountFieldInvalid",
      details: { key: "userToken" }
    })
  })

  it("saves unchecked when the plugin has no check", async () => {
    const unsupported = pluginReplying(async () => {
      throw protocolError(-32601, "Method not found")
    })

    expect(await checkPluginAccount(unsupported.connect, plugin, account)).toBeUndefined()
  })

  it("refuses the account when the plugin can't start", async () => {
    await expect(checkPluginAccount(offline, plugin, account)).rejects.toMatchObject({
      status: 502,
      message: "Couldn't start Slack to check this account: not connected"
    })
  })

  it("refuses the account when the plugin fails while checking it", async () => {
    const { connect } = pluginReplying(async () => {
      throw protocolError(-32001, "Request timed out")
    })

    await expect(checkPluginAccount(connect, plugin, account)).rejects.toMatchObject({
      status: 502,
      message: "Slack couldn't check this account: Request timed out"
    })
  })
})
