import { expect, it } from "vitest"

import { fal, setupPlugins } from "./runner-plugins-test-support.ts"

const catalog = { action: "catalog" }
const call = (plugin: string, tool = "models.search") => ({
  action: "call",
  plugin,
  tool,
  arguments: { query: "video" }
})

it("uses the synced MCP grant for Fal and renews a rejected token through the account lease", async () => {
  const { consent, write, describe, send, vault, upstream } = await setupPlugins()
  await consent()
  await write("Fal", fal)
  const found = await describe("fal")
  expect(found).toMatchObject({
    name: "Fal",
    auth: "mcpOAuth",
    connectionState: "connected",
    tools: [{ name: "models.search", inputSchema: { properties: { query: { type: "string" } } } }]
  })
  expect(JSON.stringify(found)).not.toMatch(/private|initial-access|credential|https:|_meta/i)

  const result = await send(call(found.id))
  expect(result).toEqual({ content: [{ type: "text", text: "model returned" }] })
  expect(upstream.calls).toMatchObject([
    { auth: "Bearer initial-access", team: "private-header" },
    {
      auth: "Bearer renewed-access",
      team: "private-header",
      params: { name: "models.search", arguments: { query: "video" } }
    }
  ])
  expect(upstream.refresh).toHaveLength(1)
  expect(upstream.refresh[0]?.get("refresh_token")).toBe("private-refresh")
  expect(vault.actions).toEqual(["read", "read", "read", "acquire", "start", "commit"])
  expect(vault.read()).toMatchObject({
    accessToken: "renewed-access",
    refreshToken: "rotated-refresh"
  })
})

it("exposes only live enabled definitions and rechecks access when a runner invokes a saved path", async () => {
  const { consent, write, send, describe, upstream } = await setupPlugins()
  await consent()
  await write("Fal", fal)
  await write("Off", { ...fal, name: "Off", enabled: false })
  await write("Removed", { ...fal, name: "Removed" }, "mcps", true)
  await write("Broken", { ...fal, name: "Broken", oauthCredential: null })
  await write("Local", {
    name: "Local",
    enabled: true,
    transport: "stdio",
    authType: "none",
    command: "private-command"
  })
  await write("enable|other-machine|Fal", { enabled: false }, "mcp-overlays")

  const items = await send(catalog)
  expect(items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: "Fal", connectionState: "connected" }),
      expect.objectContaining({ name: "Broken", connectionState: "needsAuthorization", tools: [] }),
      expect.objectContaining({ name: "Local", connectionState: "unavailable", tools: [] })
    ])
  )
  expect(items).toHaveLength(3)
  expect(JSON.stringify(items)).not.toContain("private-command")
  const local = await describe("Local")
  expect(await send(call(local.id))).toEqual({ localPlugin: "Local" })
  await write("enable|assigned-runner|Local", { enabled: false }, "mcp-overlays")
  await expect(send(call(local.id))).rejects.toMatchObject({ status: 404 })

  const { id } = await describe("Fal")
  await expect(send(call(id, "appOnly"))).rejects.toMatchObject({ status: 404 })
  await expect(send(call(id, "unlisted"))).rejects.toMatchObject({ status: 404 })
  expect(upstream.calls).toEqual([])

  await write("enable|assigned-runner|Fal", { enabled: false }, "mcp-overlays")
  await expect(send(call(id))).rejects.toMatchObject({ status: 404 })
  await write("enable|assigned-runner|Fal", null, "mcp-overlays", true)
  await write("Fal", { ...fal, enabled: false })
  await expect(send(call(id))).rejects.toMatchObject({ status: 404 })
  expect(upstream.calls).toEqual([])
})

it("rejects unconsented, misassigned, inactive and caller-configured access before using credentials", async () => {
  const { consent, write, send, place, access, otherAccess, vault, upstream } = await setupPlugins()
  await write("Fal", fal)
  await expect(send(catalog)).rejects.toMatchObject({ status: 409 })
  await consent()
  await expect(send(catalog, { ...access, deviceId: "other" })).rejects.toMatchObject({
    status: 404
  })
  await expect(send(catalog, await otherAccess())).rejects.toMatchObject({ status: 404 })
  await expect(
    send({ ...catalog, url: "https://other.example", oauthCredential: fal.oauthCredential })
  ).rejects.toMatchObject({ status: 400 })
  await place({ state: "archived" })
  await expect(send(catalog)).rejects.toMatchObject({ status: 403 })
  await place({ power: "paused" })
  await expect(send(catalog)).rejects.toMatchObject({ status: 403 })
  await place({ power: "waking" })
  await expect(send(catalog)).rejects.toMatchObject({ status: 403 })
  expect(vault.actions).toEqual([])
  expect(upstream.fetchImpl).not.toHaveBeenCalled()
})

it.each([
  { harnessId: "codex" as const },
  { harnessId: "plugin" as const },
  { authMethod: "apiKey" as const },
  { ownership: "external" as const },
  { subject: "https://elsewhere.example/mcp" },
  { subject: "https://mcp.fal.example/mcp-admin" }
])(
  "refuses an unrelated grant even before refreshing it ($subject $harnessId)",
  async (overrides) => {
    const { consent, write, describe, vault, upstream } = await setupPlugins({
      ...overrides,
      expiresAt: 0
    })
    await consent()
    await write("Fal", fal)
    expect(await describe("Fal")).toMatchObject({ connectionState: "needsAuthorization" })
    expect(vault.actions).toEqual(["read"])
    expect(upstream.fetchImpl).not.toHaveBeenCalled()
  }
)

it("routes bundled accounts only to the local installation and rejects HTTP impersonation", async () => {
  const { consent, write, describe, send, vault, upstream } = await setupPlugins()
  const catalogId = "dev.codevisor/linear"
  const plugin = {
    name: "Linear",
    catalogId,
    enabled: true,
    transport: "stdio",
    command: "codevisor-plugin",
    args: [catalogId],
    authType: "none"
  }
  await consent()
  await write("Linear", plugin)
  await write(
    "work",
    {
      id: "work",
      label: "Work",
      plugin: catalogId,
      method: "oauth2",
      status: "ok",
      createdAt: "2026-01-01",
      values: {},
      secretsSet: [],
      credential: fal.oauthCredential
    },
    "plugin-accounts"
  )

  const local = await describe("Linear")
  expect(local).toMatchObject({
    auth: "oauth2",
    accounts: ["Work"],
    connectionState: "unavailable"
  })
  expect(await send(call(local.id))).toEqual({ localPlugin: "Linear", catalogId })
  expect(JSON.stringify(local)).not.toContain(fal.oauthCredential.key)

  await write("Linear", { ...plugin, transport: "http", url: "https://unrelated.example/mcp" })
  const changed = await describe("Linear")
  expect(changed).toMatchObject({ connectionState: "needsAuthorization", tools: [] })
  await expect(send(call(local.id))).rejects.toMatchObject({ status: 404 })
  await expect(send(call(changed.id))).rejects.toMatchObject({ status: 409 })
  expect(vault.actions).toEqual([])
  expect(upstream.fetchImpl).not.toHaveBeenCalled()
})

it("keeps static authorization and custom headers inside Cloud, including reflected errors", async () => {
  const { consent, write, describe, send, upstream, vault } = await setupPlugins()
  await consent()
  const token = "private-static-token"
  await write("Static", {
    name: "Static",
    enabled: true,
    transport: "http",
    url: "https://service.example/mcp",
    authType: "bearer",
    bearerToken: token,
    headers: { "X-Team": "static-workspace" }
  })
  const found = await describe("Static")
  expect(JSON.stringify(found)).not.toMatch(/private-static-token|static-workspace|https:/)
  await send(call(found.id))
  expect(upstream.calls).toMatchObject([{ auth: "Bearer " + token, team: "static-workspace" }])

  upstream.settings.text = "Reflected " + token
  await expect(send(call(found.id))).rejects.toMatchObject({
    status: 502,
    message: expect.not.stringContaining(token)
  })
  upstream.settings.reject = true
  await expect(send(call(found.id))).rejects.toMatchObject({
    status: 502,
    message: expect.not.stringContaining(token)
  })
  expect(vault.actions).toEqual([])
})

it("never contacts plaintext, loopback or host-overridden targets", async () => {
  const { consent, write, describe, upstream } = await setupPlugins()
  await consent()
  for (const options of [
    { url: "http://plain.example/mcp" },
    { url: "https://127.0.0.1/mcp" },
    { url: "https://[::ffff:127.0.0.1]/mcp" },
    { url: "https://user:pass@service.example" },
    { url: "https://service.example", headers: { Host: "internal" } }
  ]) {
    await write("Service", {
      name: "Service",
      enabled: true,
      authType: "none",
      transport: "http",
      ...options
    })
    expect(await describe("Service")).toMatchObject({ connectionState: "error" })
  }
  expect(upstream.fetchImpl).not.toHaveBeenCalled()
})
