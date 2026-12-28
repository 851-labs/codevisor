import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { PluginCatalogEntry } from "@codevisor/api"
import { describe, expect, it, onTestFinished } from "vitest"

import { makeToolIconStore } from "../infra/tool-icons.js"
import { pluginIconSources } from "./plugin-icon-sources.js"

const entry = (id: string, extra: Partial<PluginCatalogEntry> = {}): PluginCatalogEntry => ({
  id,
  name: id,
  description: "",
  publisher: "acme",
  version: "1",
  source: "popular",
  transport: "http",
  install: { kind: "bundled" },
  capabilities: { tools: [], events: [], skills: [], panes: [], ingress: [] },
  ...extra
})

const catalogOf = (
  listed: ReadonlyArray<PluginCatalogEntry>
): Parameters<typeof pluginIconSources>[1] => ({
  entry: (id: string) => listed.find((candidate) => candidate.id === id)
})

const installedLocally: Parameters<typeof pluginIconSources>[0] = async (id) => {
  if (id === "installation") return { catalogId: "dev.codevisor/sentry" }
  if (id === "gmail-server") return { catalogId: "dev.codevisor/gmail" }
  if (id === "unlisted-server") return { catalogId: "dev.codevisor/gone" }
  return {}
}

const requestUrl = (input: string | URL | Request): string =>
  input instanceof Request ? input.url : input.toString()

const localPluginIcons = async (iconUrl: string, fetchImpl: typeof fetch) => {
  const dir = await mkdtemp(join(tmpdir(), "plugin-icons-"))
  const refreshes: Array<Promise<unknown>> = []
  onTestFinished(async () => {
    await Promise.allSettled(refreshes)
    await rm(dir, { recursive: true, force: true })
  })
  const catalog = catalogOf([
    entry("dev.codevisor/sentry", {
      transport: "stdio",
      iconUrl,
      docsUrl: "https://codevisor.dev/docs/plugins/sentry"
    })
  ])
  let now = 0
  const icons = makeToolIconStore({
    dir,
    mcpSources: pluginIconSources(installedLocally, catalog),
    fetchImpl,
    now: () => now,
    background: (task) => refreshes.push(task)
  })
  return {
    icons,
    expire: () => {
      now += 8 * 24 * 60 * 60 * 1000
    },
    refreshes
  }
}

describe("plugin icon sources", () => {
  it("rejects insecure catalog logos before making a request", async () => {
    const requests: Array<string> = []
    const { icons } = await localPluginIcons("http://example.org/logo.png", async (input) => {
      requests.push(requestUrl(input))
      return new Response(null)
    })

    expect(await icons.mcp("installation", undefined, "light")).toBeUndefined()
    expect(requests).toEqual([])
  })

  it("never substitutes a docs or image host favicon for a missing local plugin logo", async () => {
    const iconUrl = "https://github.com/getsentry.png"
    const requests: Array<string> = []
    const { icons } = await localPluginIcons(iconUrl, async (input) => {
      const url = requestUrl(input)
      requests.push(url)
      if (url === iconUrl) return new Response(null, { status: 503 })
      return new Response(Buffer.from([0, 0, 1, 0, 1, 0, 16, 16]))
    })

    expect(await icons.mcp("installation", undefined, "dark")).toBeUndefined()
    expect(requests).toEqual([iconUrl])
  })

  it("shares the catalog logo across installations and themes and keeps it during an outage", async () => {
    let requests = 0
    const { icons, expire, refreshes } = await localPluginIcons(
      "https://github.com/getsentry.png",
      async () => {
        requests += 1
        if (requests > 1) throw new Error("offline")
        return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>')
      }
    )

    const logo = await icons.mcp("dev.codevisor/sentry", undefined, "light")
    expect(logo?.contentType).toBe("image/png")
    expect(await icons.mcp("installation", undefined, "dark")).toEqual(logo)
    expect(requests).toBe(1)

    expire()
    const stale = await icons.mcp("installation", undefined, "dark")
    await Promise.all(refreshes)
    expect(stale).toEqual(logo)
    expect(requests).toBe(2)
    expect(await icons.mcp("installation", undefined, "dark")).toEqual(logo)
  })

  it("prefers an installed server's own icons, then the catalog's icon and website", async () => {
    const catalog = catalogOf([
      entry("app.linear/linear", {
        url: "https://mcp.linear.app/mcp",
        iconUrl: "https://static.linear.app/icon.png",
        docsUrl: "https://linear.app"
      }),
      entry("dev.codevisor/gmail", { iconUrl: "https://www.gstatic.com/gmail.png" }),
      entry("dev.codevisor/plain")
    ])
    const sources = pluginIconSources(
      async (id) => (id === "server-1" ? { url: "https://mcp.example.com" } : undefined),
      catalog
    )

    expect(await sources("server-1")).toEqual({ url: "https://mcp.example.com" })
    expect(await sources("app.linear/linear")).toEqual({
      url: "https://mcp.linear.app/mcp",
      icons: [{ src: "https://static.linear.app/icon.png" }],
      websiteUrl: "https://linear.app"
    })
    expect(await sources("dev.codevisor/gmail")).toEqual({
      catalogIconUrl: "https://www.gstatic.com/gmail.png"
    })
    expect(await sources("dev.codevisor/plain")).toEqual({})
    expect(await sources("missing/plugin")).toBeUndefined()
    expect(await sources("4f1c-uuid")).toBeUndefined()
  })

  it("uses the catalog icon for an installed local plugin that has none of its own", async () => {
    const catalog = catalogOf([
      entry("dev.codevisor/gmail", { iconUrl: "https://www.gstatic.com/gmail.png" })
    ])
    const sources = pluginIconSources(installedLocally, catalog)

    expect(await sources("gmail-server")).toEqual({
      catalogIconUrl: "https://www.gstatic.com/gmail.png"
    })
    expect(await sources("unlisted-server")).toEqual({ catalogId: "dev.codevisor/gone" })
    expect(await sources("custom-server")).toEqual({})
  })

  it("still finds catalog icons when MCP is unavailable", async () => {
    const catalog = catalogOf([entry("com.zillow/mcp", { url: "https://mcp.zillow.com/api/v2" })])

    expect(await pluginIconSources(undefined, catalog)("com.zillow/mcp")).toEqual({
      url: "https://mcp.zillow.com/api/v2"
    })
  })
})
