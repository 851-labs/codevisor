import { PluginEventSubscription, RunnerChatPromptCommand, SealedChatCommand } from "@codevisor/api"
import { chatAddress } from "@codevisor/cloud-crypto/chat-cipher"
import { cloudChat, cloudChatSessionState, sandboxConsent } from "@codevisor/cloud-db/schema"
import { accountPath, RealtimeClient } from "@codevisor/cloud-realtime"
import { eq } from "drizzle-orm"
import { Schema } from "effect"
import { expect, it } from "vitest"
import { z } from "zod"

import { promptQueue } from "../../src/chats/chat-prompts.ts"
import { runManagedEvents } from "../../src/chats/events/event-schedule.ts"
import { managedEvents } from "../../src/chats/events/subscriptions.ts"
import { fal, setupPlugins } from "./runner-plugins-test-support.ts"

const setup = async () => {
  const world = await setupPlugins()
  await world.consent()
  const { access } = world
  const runtime = world.env.sandboxRuntime!
  const tasks: Promise<unknown>[] = []
  let now = runtime.clock.now()
  const env = {
    ...world.env,
    GITHUB_PLUGIN_CLIENT_ID: "managed-client",
    GITHUB_PLUGIN_CLIENT_SECRET: "managed-secret",
    sandboxRuntime: {
      ...runtime,
      clock: { ...runtime.clock, now: () => now },
      detach: (work: Promise<unknown>) => tasks.push(work)
    }
  }
  const send = (body: unknown) => managedEvents(env, access, body, new AbortController().signal)
  const subscribe = async (options: Record<string, unknown>) =>
    Schema.decodeUnknownSync(PluginEventSubscription)(
      await send({ action: "subscribe", ...options })
    )
  const tick = async (advance = 0) => {
    now += advance
    await runManagedEvents(env, new AbortController().signal)
    await Promise.all(tasks.splice(0))
  }
  const queue = () => promptQueue(env.DB, access.cipher, access.chatId)
  const iso = (delay = 0) => new Date(now + delay).toISOString()
  return { ...world, env, tick, queue, iso, send, subscribe }
}

const captureCommands = ({ env, access }: Awaited<ReturnType<typeof setup>>) => {
  const commands: (typeof RunnerChatPromptCommand.Type)[] = []
  const path = accountPath(access.userId, "/machines/" + access.deviceId + "/chat-commands")
  env.realtime = new RealtimeClient({
    baseUrl: "https://realtime.example",
    token: async () => "internal",
    transport: async (request) => {
      if (new URL(request.url).pathname !== path) return Response.json({ ok: true })
      const envelope = Schema.decodeUnknownSync(SealedChatCommand)(await request.json())
      const address = chatAddress(envelope.chatId, "command")
      const raw = await access.cipher.open(address, envelope.sealed)
      commands.push(Schema.decodeUnknownSync(RunnerChatPromptCommand)(JSON.parse(raw)))
      return Response.json({ outcome: commands.length === 1 ? "full" : "queued" })
    }
  })
  return commands
}

it("keeps one encrypted reminder across competing sweeps, pause, waking and a full command inbox", async () => {
  const world = await setup()
  const { env, access, place, subscribe, send, tick, queue } = world
  const commands = captureCommands(world)
  const note = "check the private build"
  await subscribe({ plugin: "Clock", event: "after", arguments: { seconds: 10 }, note })
  await place({ power: "paused" })
  await tick(9999)
  expect(await queue()).toEqual([])
  await Promise.all([tick(1), tick()])
  const [pending] = await queue()
  expect(await queue()).toEqual([
    expect.objectContaining({ origin: "system", text: expect.stringContaining(note) })
  ])
  const state = await env.DB.select()
    .from(cloudChatSessionState)
    .where(eq(cloudChatSessionState.chatId, access.chatId))
  expect(JSON.stringify(state)).not.toContain(note)
  await place({ power: "waking" })
  await tick()
  expect(commands).toEqual([])

  await place({})
  await tick()
  expect(commands).toEqual([
    expect.objectContaining({ promptId: pending!.id, text: pending!.text })
  ])
  expect(await queue()).toEqual([])
  expect(await send({ action: "subscriptions" })).toEqual({ subscriptions: [] })
  const revision = async () =>
    (
      await env.DB.select({ revision: cloudChat.revision })
        .from(cloudChat)
        .where(eq(cloudChat.chatId, access.chatId))
    )[0]!.revision
  const dispatched = await revision()
  await tick(29_999)
  expect(commands).toHaveLength(1)
  await tick(1)
  await tick(60_000)
  expect(commands).toEqual([commands[0], commands[0]])
  expect(await revision()).toBe(dispatched)
})

it("coalesces missed clock runs after consent is restored and respects cancellation", async () => {
  const { env, access, tick, queue, place, subscribe, consent, send } = await setup()
  const every = {
    plugin: "clock",
    event: "every",
    arguments: { cron: "* * * * *", timezone: "UTC" }
  }
  await expect(subscribe({ ...every, arguments: { cron: "bad" } })).rejects.toMatchObject({
    status: 400
  })
  const watch = await subscribe(every)
  await place({ power: "paused" })
  await env.DB.delete(sandboxConsent).where(eq(sandboxConsent.userId, access.userId))
  await tick(180_000)
  expect(await queue()).toEqual([])
  await consent()
  await tick()
  await tick()
  expect(await queue()).toMatchObject([{ text: expect.stringContaining('"missedRuns":2') }])
  await place({})
  expect(await send({ action: "unsubscribe", subscriptionId: watch.id })).toEqual({ removed: true })
  await place({ power: "paused" })
  await tick(60_000)
  expect(await queue()).toHaveLength(1)
})

const rpc = z.object({
  id: z.unknown().optional(),
  method: z.string(),
  params: z.unknown().optional()
})
const event = "model.updated"
const topic = { plugin: "Fal", event }
const pluginFeed = async (mode: "push" | "poll") => {
  const world = await setup()
  await world.write(fal.name, fal)
  const calls: { auth: string | null; params: unknown }[] = []
  const entries = [
    { eventId: "1", name: event, data: { status: "draft" } },
    { eventId: "2", name: event, data: { status: "ready" } }
  ]
  world.upstream.fetchImpl.mockImplementation(async (input, init) => {
    const request = new Request(input, init)
    if (request.method !== "POST") return new Response(null, { status: 405 })
    const { id, method, params } = rpc.parse(await request.json())
    const base = { jsonrpc: "2.0", id }
    const result = (value: unknown) => Response.json({ ...base, result: value })
    if (method === "initialize")
      return result({
        protocolVersion: "2025-11-25",
        capabilities: { extensions: { "io.modelcontextprotocol/events": {} } },
        serverInfo: { name: "remote", version: "1" }
      })
    if (method.startsWith("notifications/")) return new Response(null, { status: 202 })
    if (method === "events/list")
      return result({
        events: [
          {
            name: event,
            delivery: [mode],
            payloadSchema: { type: "object", properties: { status: { type: "string" } } }
          }
        ]
      })
    if (method === "events/poll" || method === "events/stream")
      calls.push({ auth: request.headers.get("authorization"), params })
    if (method === "events/poll") return result({ events: entries, cursor: "next" })
    if (method === "events/stream") {
      const messages = entries.map((entry) => ({
        jsonrpc: "2.0",
        method: "notifications/events/event",
        params: { ...entry, cursor: entry.eventId }
      }))
      const body = [...messages, { ...base, result: {} }]
        .map((value) => "event: message\ndata: " + JSON.stringify(value) + "\n\n")
        .join("")
      return new Response(body, { headers: { "content-type": "text/event-stream" } })
    }
    return new Response(null, { status: 400 })
  })
  return { ...world, calls }
}

it.each(["poll", "push"] as const)(
  "resumes %s events from the saved cursor and filters duplicate matches while paused",
  async (mode) => {
    const { calls, tick, queue, send, place, subscribe, write, access } = await pluginFeed(mode)
    const filter = 'status == "ready"'
    const created = await subscribe({ ...topic, filter })
    await place({ power: "paused" })
    await tick()
    await tick(130_000)
    expect(calls).toMatchObject([
      { auth: "Bearer initial-access", params: { name: event, cursor: null } },
      {
        auth: "Bearer initial-access",
        params: { name: event, cursor: mode === "poll" ? "next" : "2" }
      }
    ])
    const messages = await queue()
    expect(messages).toMatchObject([{ text: expect.stringContaining('"status":"ready"') }])
    expect(JSON.stringify(messages)).not.toContain("initial-access")
    await place({})
    expect(await send({ action: "preview", ...topic, filter })).toMatchObject({
      scanned: 2,
      matched: [{ eventId: expect.any(String) }]
    })
    const eventId = messages[0]!.id.slice("plugin-event:".length)
    expect(await send({ action: "get", eventId })).toMatchObject({
      sourceEventId: "2",
      plugin: created.plugin,
      data: { status: "ready" }
    })
    await write("enable|" + access.deviceId + "|Fal", { enabled: false }, "mcp-overlays")
    await place({ power: "paused" })
    await tick(130_000)
    expect(calls).toHaveLength(2)
  }
)

const github = {
  name: "GitHub",
  catalogId: "dev.codevisor/github",
  authType: "none",
  enabled: true,
  transport: "stdio",
  command: "codevisor-plugin",
  args: ["dev.codevisor/github"]
}
const publication = {
  plugin: github.catalogId,
  event: "release.published",
  arguments: { repo: "acme/project" }
}
const releasesUrl = "https://api.github.com/repos/acme/project/releases?per_page=50&page=1"
const tokenUrl = "https://github.com/login/oauth/access_token"

const githubFeed = async () => {
  const world = await setup()
  const { write, vault, upstream, iso } = world
  await write(github.name, github)
  const credential = vault.seed({
    harnessId: "plugin",
    subject: "octocat",
    ownership: "managed",
    accessToken: "original-access",
    refreshToken: "private-refresh",
    expiresAt: Date.parse(iso(301_000)),
    credential: {
      managedClient: "github-plugin",
      client: { client_id: "managed-client" },
      authorizationServerUrl: "https://github.com",
      authorizationServerMetadata: {
        issuer: "https://github.com",
        response_types_supported: ["code"],
        authorization_endpoint: "https://github.com/login/oauth/authorize",
        token_endpoint: tokenUrl,
        token_endpoint_auth_methods_supported: ["client_secret_post", "none"]
      }
    }
  })
  const account = {
    id: "account",
    plugin: github.catalogId,
    identity: "octocat",
    label: "Work",
    method: "oauth2",
    status: "ok",
    createdAt: iso(),
    values: {},
    secretsSet: [],
    credential
  }
  await write(account.id, account, "plugin-accounts")
  const release = {
    id: 11,
    name: "Old",
    draft: false,
    published_at: iso(),
    tag_name: "v1",
    html_url: "https://github.com/acme/project/releases/tag/v1",
    author: { login: "octocat" }
  }
  const items: unknown[] = [release]
  const requests: Request[] = []
  const grants: URLSearchParams[] = []
  upstream.fetchImpl.mockImplementation(async (input, init) => {
    const request = new Request(input, init)
    requests.push(request)
    if (request.url === tokenUrl) {
      grants.push(new URLSearchParams(await request.text()))
      return Response.json({
        access_token: "new-access",
        token_type: "bearer",
        refresh_token: "next-refresh",
        expires_in: 3600
      })
    }
    if (request.url !== releasesUrl) return new Response(null, { status: 404 })
    return Response.json(items)
  })
  return { ...world, account, requests, release, items, grants }
}

it("polls only new published GitHub releases with a refreshed account while paused and deduplicates repeated pages", async () => {
  const {
    send,
    subscribe,
    place,
    tick,
    queue,
    requests,
    account,
    vault,
    release,
    items,
    iso,
    grants
  } = await githubFeed()
  expect(await send({ action: "topics", query: "GitHub" })).toMatchObject({
    types: [{ name: publication.event, delivery: ["poll"] }]
  })
  const created = await subscribe({
    ...publication,
    accountId: "Work",
    filter: 'ref.startsWith("v")'
  })
  expect(created).toMatchObject({ accountId: account.id, arguments: { repo: "acme/project" } })
  expect(JSON.stringify(created)).not.toContain(account.credential.key)
  await place({ power: "paused" })
  items.unshift({ ...release, id: 12, draft: true, published_at: null })
  items.unshift({
    ...release,
    id: 13,
    name: "Published",
    tag_name: "v2",
    published_at: iso(10_000)
  })
  await tick(60_000)
  await tick(60_000)
  expect(requests.map(({ url }) => url)).toEqual([releasesUrl, tokenUrl, releasesUrl, releasesUrl])
  expect(requests.every((request) => request.redirect === "error")).toBe(true)
  expect(requests[0]!.headers.get("authorization")).toBe("Bearer original-access")
  expect(requests[2]!.headers.get("authorization")).toBe("Bearer new-access")
  expect(grants[0]?.get("client_secret")).toBe("managed-secret")
  expect(grants[0]?.get("refresh_token")).toBe("private-refresh")
  expect(vault.read(account.credential).refreshToken).toBe("next-refresh")
  const messages = await queue()
  expect(messages).toMatchObject([
    { origin: "system", text: expect.stringContaining('"ref":"v2"') }
  ])
  expect(JSON.stringify(messages)).not.toMatch(/private-refresh|new-access|managed-secret/)
  await place({})
  const eventId = messages[0]!.id.slice("plugin-event:".length)
  expect(await send({ action: "get", eventId })).toMatchObject({
    accountId: account.id,
    sourceEventId: "release:13",
    data: { repo: "acme/project", author: "octocat", title: "Published", action: "published" }
  })
})

it("rejects unsafe repositories, other bundled events, noncatalog commands and inactive accounts before contacting GitHub", async () => {
  const { send, subscribe, write, requests, account, vault } = await githubFeed()
  await expect(
    subscribe({ ...publication, arguments: { repo: "../other" } })
  ).rejects.toMatchObject({ status: 400 })
  await expect(subscribe({ ...publication, event: "issue.opened" })).rejects.toMatchObject({
    status: 404
  })
  await expect(subscribe({ ...publication, accountId: "missing" })).rejects.toMatchObject({
    status: 404
  })
  for (const changed of [
    { command: "local" },
    { args: ["other"] },
    { catalogId: "example/github" }
  ]) {
    await write(github.name, { ...github, ...changed })
    expect(await send({ action: "topics", query: "GitHub" })).toEqual({ types: [] })
    await expect(subscribe(publication)).rejects.toMatchObject({ status: 404 })
  }
  await write(github.name, github)
  await write(account.id, { ...account, status: "revoked" }, "plugin-accounts")
  await expect(subscribe(publication)).rejects.toMatchObject({ status: 404 })
  expect(requests).toEqual([])
  expect(vault.actions).toEqual([])
})
