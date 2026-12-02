import { decode, FEATURE_FLAGS_NAMESPACE, McpServer, PluginCatalogResponse } from "@codevisor/api"
import { Schema } from "effect"
import { describe, expect, it, vi } from "vitest"

import { run } from "../server-context.js"
import { jsonRequest } from "../test-support.js"
import {
  alertsServer,
  catalogFixture,
  type FixtureServer,
  flaggedServer,
  openServer,
  ticketsServer,
  weatherServer
} from "./plugin-catalog-test-support.js"
import { makePluginCatalog } from "./plugin-catalog.js"
import { post, startPluginApp, startWithoutPlugins } from "./plugin-test-support.js"

const catalogApp = async () => {
  const fixture = await catalogFixture(undefined, [ticketsServer, weatherServer, openServer])
  const running = await startPluginApp({ catalog: fixture.options })
  return { ...running, fixture }
}

type CatalogApp = Awaited<ReturnType<typeof catalogApp>>

const install = (running: CatalogApp, id: string, values: Record<string, unknown> = {}) =>
  post(running, `/v1/plugins/catalog/${encodeURIComponent(id)}/install`, { values })

const installed = async (running: CatalogApp, id: string, values: Record<string, unknown> = {}) =>
  decode(McpServer)((await install(running, id, values)).body)

const entryIds = async (running: CatalogApp, path: string) =>
  decode(PluginCatalogResponse)((await jsonRequest(running.server, path)).body).entries.map(
    (entry) => entry.id
  )

const flaggedApp = async (
  flagged: FixtureServer = flaggedServer,
  successors: ReadonlyArray<FixtureServer> = []
) => {
  const fixture = await catalogFixture([alertsServer, flagged, ...successors], [ticketsServer])
  return { ...(await startPluginApp({ catalog: fixture.options })), fixture }
}

const replacingServer = {
  ...flaggedServer,
  _meta: {
    "dev.codevisor/plugin": {
      bundled: "mail",
      featureFlag: "mailPlugin",
      replaces: "io.example/tickets"
    }
  }
}

let flagWrites = 0

const setFlag = (
  running: Awaited<ReturnType<typeof flaggedApp>>,
  value: unknown,
  deleted = false,
  key = "mailPlugin"
) =>
  run(
    running.services.db.mergeSyncEntries(FEATURE_FLAGS_NAMESPACE, [
      {
        key,
        value,
        deleted,
        timestamp: { wallMs: flagEpochMs + ++flagWrites, counter: 0, deviceId: "mac" }
      }
    ])
  )

const flagEpochMs = Date.parse("2026-10-29T12:00:00.000Z")

const flaggedId = "dev.codevisor/mail"

describe("feature-flagged catalog plugins", () => {
  it("stay out of browsing, describing, installing and agent search until their flag is on", async () => {
    const running = await flaggedApp()
    await setFlag(running, false)

    const listed = await entryIds(running, "/v1/plugins/catalog")
    const described = await jsonRequest(
      running.server,
      `/v1/plugins/catalog/${encodeURIComponent(flaggedId)}`
    )
    const refused = await install(running, flaggedId)
    const searched = await jsonRequest(running.server, "/v1/plugins/search?query=mail")
    await setFlag(running, true)
    const shown = await entryIds(running, "/v1/plugins/catalog")
    const found = await jsonRequest(running.server, "/v1/plugins/search?query=mail")

    expect(listed).toEqual(["dev.codevisor/alerts", "io.example/tickets"])
    expect([described.status, refused.status]).toEqual([404, 404])
    expect(JSON.stringify(searched.body)).not.toContain(flaggedId)
    expect(shown).toEqual(["dev.codevisor/alerts", flaggedId, "io.example/tickets"])
    expect(JSON.stringify(found.body)).toContain(flaggedId)
  })

  it("hide the popular entry they replace only while their flag is on", async () => {
    const running = await flaggedApp(replacingServer)
    await setFlag(running, false)

    const before = await entryIds(running, "/v1/plugins/catalog")
    await setFlag(running, true)
    const after = await entryIds(running, "/v1/plugins/catalog")
    const replaced = await jsonRequest(
      running.server,
      `/v1/plugins/catalog/${encodeURIComponent("io.example/tickets")}`
    )

    expect(before).toEqual(["dev.codevisor/alerts", "io.example/tickets"])
    expect(after).toEqual(["dev.codevisor/alerts", flaggedId])
    expect(replaced.status).toBe(404)
  })

  it("hide what an earlier replacement replaced once a later one in the chain is offered", async () => {
    const successor = {
      ...flaggedServer,
      name: "dev.codevisor/mail-next",
      title: "Mail Next",
      _meta: {
        "dev.codevisor/plugin": {
          bundled: "mail-next",
          featureFlag: "developerMode",
          replaces: flaggedId
        }
      }
    }
    const running = await flaggedApp(replacingServer, [successor])
    await setFlag(running, false)

    const before = await entryIds(running, "/v1/plugins/catalog")
    await setFlag(running, true, false, "developerMode")
    const after = await entryIds(running, "/v1/plugins/catalog")

    expect(before).toEqual(["dev.codevisor/alerts", "io.example/tickets"])
    expect(after).toEqual(["dev.codevisor/alerts", successor.name])
  })

  it("keeps an installed copy working after the flag is turned off", async () => {
    const running = await flaggedApp()
    await setFlag(running, true)
    const copy = await installed(running, flaggedId)

    await setFlag(running, true, true)
    const searched = await jsonRequest(running.server, "/v1/plugins/search?query=mail")
    const servers = decode(Schema.Array(McpServer))(
      (await jsonRequest(running.server, "/v1/mcps")).body
    )

    expect(await entryIds(running, "/v1/plugins/catalog")).not.toContain(flaggedId)
    expect(servers.map((server) => server.id)).toContain(copy.id)
    expect(JSON.stringify(searched.body)).toContain(copy.id)
    expect(running.services.pluginCatalog.entry(flaggedId)).toMatchObject({
      featureFlag: "mailPlugin"
    })
  })
})

describe("plugin catalog routes", () => {
  it("lists the curated catalog and narrows it to a query", async () => {
    const running = await catalogApp()

    const featured = await entryIds(running, "/v1/plugins/catalog")
    const searched = await entryIds(running, "/v1/plugins/catalog?query=weather")

    expect(featured).toEqual([
      "dev.codevisor/alerts",
      "dev.codevisor/devtool",
      "io.example/tickets",
      "io.example/weather",
      "io.example/open"
    ])
    expect(searched).toEqual(["io.example/weather"])
  })

  it("describes one catalog plugin", async () => {
    const running = await catalogApp()

    const alerts = await jsonRequest(
      running.server,
      `/v1/plugins/catalog/${encodeURIComponent("dev.codevisor/alerts")}`
    )
    const weather = await jsonRequest(
      running.server,
      `/v1/plugins/catalog/${encodeURIComponent("io.example/weather")}`
    )
    const unknown = await jsonRequest(
      running.server,
      `/v1/plugins/catalog/${encodeURIComponent("io.example/nope")}`
    )

    expect(alerts.body).toMatchObject({ id: "dev.codevisor/alerts", install: { kind: "bundled" } })
    expect(weather.body).toMatchObject({ id: "io.example/weather", source: "popular" })
    expect([unknown.status, unknown.body]).toEqual([
      404,
      { error: "Unknown plugin: io.example/nope" }
    ])
  })

  it("installs a bundled plugin once, launched by the catalog", async () => {
    const running = await catalogApp()

    const first = await installed(running, "dev.codevisor/alerts")
    const second = await installed(running, "dev.codevisor/alerts")

    expect(second.id).toBe(first.id)
    expect(first).toMatchObject({
      name: "Alerts",
      catalogId: "dev.codevisor/alerts",
      catalogVersion: "2.0.0",
      transport: "stdio",
      command: "codevisor-plugin",
      args: ["dev.codevisor/alerts"]
    })
  })

  it("installs a package plugin with its arguments and environment filled in", async () => {
    const running = await catalogApp()

    const weather = await installed(running, "io.example/weather", {
      "env:WEATHER_KEY": "secret-key",
      "arg:0": "/tmp/weather"
    })

    expect(weather).toMatchObject({
      catalogId: "io.example/weather",
      catalogVersion: "1.2.0",
      transport: "stdio",
      command: "/usr/bin/false",
      args: ["-y", "@example/weather@1.2.0", "/tmp/weather", "--units", "metric"],
      environmentNames: ["WEATHER_KEY", "WEATHER_REGION"]
    })
    expect(JSON.stringify(weather)).not.toContain("secret-key")
  })

  it("installs remote plugins with their headers, and asks for required ones", async () => {
    const running = await catalogApp()

    const missing = await install(running, "io.example/tickets")
    const tickets = await installed(running, "io.example/tickets", {
      "header:Authorization": "Bearer token"
    })
    const open = await installed(running, "io.example/open")

    expect([missing.status, missing.body]).toEqual([400, { error: "Authorization is required" }])
    expect(tickets).toMatchObject({
      transport: "http",
      url: `${running.fixture.remoteUrl}/tickets`,
      headerNames: ["Authorization"]
    })
    expect(open).toMatchObject({
      transport: "http",
      url: `${running.fixture.remoteUrl}/open`,
      headerNames: []
    })
    expect(JSON.stringify(tickets)).not.toContain("Bearer token")
  })

  it("says how each plugin signs in before it is installed", async () => {
    const running = await catalogApp()
    const detectAuth = vi.spyOn(running.services.mcp, "detectAuth")
    const prepareOAuth = vi.spyOn(running.services.mcp, "prepareOAuth")
    const signIn = async (id: string) =>
      (await jsonRequest(running.server, `/v1/plugins/catalog/${encodeURIComponent(id)}/sign-in`))
        .body

    detectAuth.mockResolvedValueOnce({ authType: "oauth", detail: "" })
    const required = await signIn("io.example/open")
    detectAuth.mockResolvedValueOnce({ authType: "none", detail: "" })
    prepareOAuth.mockResolvedValueOnce(true)
    const optional = await signIn("io.example/open")
    detectAuth.mockResolvedValueOnce({ authType: "bearer", detail: "" })
    const token = await signIn("io.example/open")
    const open = await signIn("io.example/open")
    const bundled = await signIn("dev.codevisor/alerts")

    expect([required, optional, token, open, bundled]).toEqual([
      { oauth: "required" },
      { oauth: "optional" },
      { oauth: "none" },
      { oauth: "none" },
      { oauth: "none" }
    ])
  })

  it("installs a remote plugin the way the user chose to sign in", async () => {
    const running = await catalogApp()

    const signedIn = decode(McpServer)(
      (
        await post(
          running,
          `/v1/plugins/catalog/${encodeURIComponent("io.example/open")}/install`,
          {
            authType: "oauth"
          }
        )
      ).body
    )

    expect(signedIn).toMatchObject({ authType: "oauth", connectionState: "needsAuthorization" })
  })

  it("explains unknown plugins and leaves other methods to the router", async () => {
    const running = await catalogApp()

    const unknown = await install(running, "io.example/nope")
    const wrongMethod = await jsonRequest(
      running.server,
      `/v1/plugins/catalog/${encodeURIComponent("dev.codevisor/alerts")}/install`
    )

    expect([unknown.status, unknown.body]).toEqual([
      404,
      { error: "Unknown plugin: io.example/nope" }
    ])
    expect(wrongMethod.status).toBe(404)
  })

  it("answers 501 without a catalog or without MCP", async () => {
    const bare = await startWithoutPlugins()
    const catalogOnly = await startWithoutPlugins({
      pluginCatalog: makePluginCatalog({ dev: false, ...(await catalogFixture()).options })
    })

    const responses = await Promise.all([
      jsonRequest(bare, "/v1/plugins/catalog"),
      post(
        { server: catalogOnly },
        `/v1/plugins/catalog/${encodeURIComponent("dev.codevisor/alerts")}/install`
      )
    ])

    expect(responses.map((response) => [response.status, response.body])).toEqual([
      [501, { error: "Plugins unavailable" }],
      [501, { error: "Plugins unavailable" }]
    ])
  })
})
