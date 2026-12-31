import { decode, McpServer } from "@codevisor/api"
import { systemOAuthClock } from "@codevisor/mcp/src/mcp-manager-core.js"
import { fakeOAuthMcpServer } from "@codevisor/server/src/infra/mcp-oauth-test-support.js"
import { jsonRequest } from "@codevisor/server/src/test-support.js"
import { expect, test, vi } from "vitest"

import { shaped } from "./reading.js"
import { catalogWith, fieldAccounts, MAILBOX, startPluginMachine } from "./stand-in-plugins.js"
import { PATIENCE, startMachine } from "./tool-machine.js"

const REASON = "To watch your mail"
const capabilities = {
  tools: [{ name: "whoami", description: "Say which account is used" }],
  events: [{ name: "mail.arrived", description: "New mail" }],
  skills: [{ name: "sorting", description: "Sort mail" }],
  panes: [{ type: "inbox", title: "Inbox", resourceUri: "ui://mailbox/inbox" }],
  ingress: []
}

type Machine = Awaited<ReturnType<typeof startMachine>>

const startWithCatalog = (meta: object = {}) =>
  startMachine({ services: { pluginCatalog: catalogWith({ capabilities, ...meta }) } })

const askFor = (machine: Machine, sessionId: string, plugin: string) =>
  machine.post("/v1/plugins/setup-requests", { sessionId, plugin, reason: REASON })

const cards = async (machine: Machine, chat: string) =>
  (await machine.items(chat)).flatMap((item) => item.pluginSetups ?? [])

const finished = ({ agents }: Machine): ReadonlyArray<string> =>
  agents.prompts.flatMap(([, input]) =>
    typeof input === "string" && input.includes('type="plugin.setup_finished"') ? [input] : []
  )

test("finds plugins by any word and describes one before and after it is installed", async () => {
  const machine = await startWithCatalog({ accounts: fieldAccounts })
  const names = async (query: string) =>
    shaped<{
      items: ReadonlyArray<{ name: string }>
    }>(await machine.get(`/v1/plugins/search?query=${query}`)).items.map(({ name }) => name)
  const describe = (plugin: string) =>
    machine.get(`/v1/plugins/describe/${encodeURIComponent(plugin)}`)

  expect(await names("stand-in")).toEqual(["Mailbox"])
  expect(await names("calendar")).toEqual([])
  expect(await describe(" mailbox ")).toMatchObject({
    plugin: MAILBOX,
    installed: false,
    enabled: false,
    ready: false,
    auth: "fields",
    accounts: [],
    tools: ["whoami"],
    events: ["mail.arrived"],
    skills: ["mailbox:sorting"],
    panes: ["Inbox"],
    accountSpec: { label: "Mailbox", fields: fieldAccounts.fields },
    toolDetails: [{ name: "whoami", description: "Say which account is used", inputSchema: {} }],
    eventDetails: []
  })

  const { id } = decode(McpServer)(
    (await machine.post(`/v1/plugins/catalog/${encodeURIComponent(MAILBOX)}/install`, {})).body
  )
  await machine.post(`/v1/plugins/${id}/accounts`, { values: { name: "dana", token: "secret-1" } })
  expect(await names("nothing%20deliver")).toEqual(["Mailbox"])
  expect(await describe(MAILBOX)).toMatchObject({
    plugin: id,
    installed: true,
    ready: true,
    accounts: ["Mail"],
    toolDetails: expect.arrayContaining([
      expect.objectContaining({ name: "deliver", inputSchema: { type: "object", properties: {} } })
    ]),
    eventDetails: expect.arrayContaining([
      expect.objectContaining({ name: "mail.arrived", plugin: id })
    ])
  })
  const missing = await jsonRequest(machine.server, "/v1/plugins/describe/calendar")
  expect([missing.status, missing.body]).toEqual([
    404,
    { error: 'No plugin named "calendar". Search with plugins.search.' }
  ])
})

test("shows one card per chat and tells the agent when the plugin is ready", async () => {
  const machine = await startWithCatalog({ accounts: fieldAccounts })
  const { id: chat } = await machine.newChat("Needs mail")

  const first = await askFor(machine, chat, "Mailbox")
  const again = await askFor(machine, chat.toUpperCase(), MAILBOX)
  const [card, ...others] = await cards(machine, chat)

  expect(first.body).toEqual({
    outcome: "requested",
    needs: "install",
    plugin: MAILBOX,
    name: "Mailbox",
    accounts: [],
    next: expect.stringMatching(
      /^A card to install Mailbox is in the chat .*type="plugin.setup_finished"> arrives/
    )
  })
  expect(again.body).toEqual(first.body)
  expect(others).toEqual([])
  expect(card).toMatchObject({
    state: "pending",
    request: {
      plugin: MAILBOX,
      catalogId: MAILBOX,
      name: "Mailbox",
      reason: REASON,
      auth: "fields",
      machine: { id: "server-a" }
    }
  })

  const { id } = decode(McpServer)(
    (await machine.post(`/v1/plugins/catalog/${encodeURIComponent(MAILBOX)}/install`, {})).body
  )
  expect((await askFor(machine, chat, "Mailbox")).body).toMatchObject({
    outcome: "requested",
    needs: "connect",
    plugin: id
  })
  expect((await cards(machine, chat)).map(({ state }) => state)).toEqual(["pending"])
  await machine.post(`/v1/plugins/${id}/accounts`, { values: { name: "dana", token: "secret-1" } })
  await vi.waitFor(() => expect(finished(machine)).toHaveLength(1), PATIENCE)

  expect(finished(machine)[0]).toMatch(
    new RegExp(
      `^<codevisor-event machine="[^"]+" machineId="server-a" type="plugin.setup_finished" plugin="Mailbox" pluginId="${id}">`
    )
  )
  expect(finished(machine)[0]).toContain("Signed-in accounts: Mail.")
  expect((await cards(machine, chat)).map(({ state }) => state)).toEqual(["connected"])
  expect((await askFor(machine, chat, "Mailbox")).body).toMatchObject({
    outcome: "ready",
    accounts: ["Mail"]
  })

  await machine.patch(`/v1/mcps/${id}`, { enabled: false })
  expect((await askFor(machine, chat, "Mailbox")).body).toMatchObject({
    outcome: "disabled",
    next: expect.stringContaining("Ask the user to turn it on in Settings › Plugins.")
  })
})

test("starts sign-in for tool servers that need it and shows no card when it can't", async () => {
  const machine = await startWithCatalog()
  const { id: chat } = await machine.newChat("Needs a tracker")
  const provider = await fakeOAuthMcpServer(systemOAuthClock)
  const add = (name: string, url: string) =>
    machine.post("/v1/mcps", { name, url, transport: "http", authType: "oauth", enabled: true })
  await add("Tracker", provider.url)
  await add("Gone", "http://127.0.0.1:9/mcp")

  const shown = await askFor(machine, chat, "Tracker")
  const refused = await askFor(machine, chat, "Gone")

  expect(shown.body).toMatchObject({ outcome: "requested", needs: "connect", name: "Tracker" })
  expect([refused.status, refused.body]).toEqual([
    409,
    {
      error: expect.stringMatching(
        /^Gone can't start sign-in on .+: .+\. No setup card was shown\.$/
      )
    }
  ])
  expect((await cards(machine, chat)).map(({ request }) => request.auth)).toEqual(["mcpOAuth"])
})

test("lets an agent search for plugins and ask for one to be set up", async () => {
  const machine = await startPluginMachine({ capabilities, accounts: fieldAccounts })
  const { id: chat } = await machine.newChat("Agent")
  const tools = await machine.toolsOf(chat)

  const found = await tools.result(
    `async () => (await plugins.search({ query: "mailbox" })).items.map((one) => one.name)`
  )
  const asked = await tools.result(
    `async () => plugins.request_setup({ plugin: "Mailbox", reason: "${REASON}" })`
  )

  expect(found.result).toEqual(["Mailbox"])
  expect(asked.result).toMatchObject({ outcome: "requested", needs: "connect", name: "Mailbox" })
  expect(await cards(machine, chat)).toHaveLength(1)
})
