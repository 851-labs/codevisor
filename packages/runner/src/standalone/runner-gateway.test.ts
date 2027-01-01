import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  FLEET_FEED_MEDIA_PATH,
  FLEET_FEED_PATH,
  GATEWAY_CHANNEL_TYPE,
  type Project
} from "@codevisor/api"
import { codevisorToolNames, makeCodevisorProvider } from "@codevisor/automation/code-execution"
import type { ChannelPeer, IncomingChannel } from "@codevisor/cloud-client"
import { HttpFailure } from "@codevisor/machine-routes"
import type { FeedGate } from "@codevisor/mcp/gateway-core"
import { makeLocalCheckouts } from "@codevisor/worktrees"
import { Schema } from "effect"
import { expect, it, onTestFinished } from "vitest"

import { openChatBindings } from "./chat-bindings.js"
import { runnerGateway } from "./runner-gateway.js"
import { runnerMachineTools } from "./runner-machine-tools.js"
import { runnerPlugins } from "./runner-plugins.js"
import { runnerShell } from "./runner-shell.js"
import type { sessionRequest } from "./session-routes.js"

const project: Project = {
  id: crypto.randomUUID(),
  name: "Game",
  createdAt: "now",
  origin: "codevisor",
  locations: []
}
const id = crypto.randomUUID()
const agent = {
  id,
  title: "Main",
  projectId: project.id,
  harnessId: "codex",
  serverId: "runner",
  origin: "codevisor",
  createdAt: "now",
  sidebarState: "inProgress",
  labels: { purpose: "testing" }
}
const peer: ChannelPeer = { kind: "machine", publicKey: "key", deviceId: "device" }
const presence = {
  deviceId: "device",
  publicKey: "key",
  serverId: "server",
  name: "Mac",
  online: true,
  lastSeenAt: "now"
}
const read = Schema.decodeUnknownSync(
  Schema.Struct({
    kind: Schema.String,
    data: Schema.optional(Schema.String),
    status: Schema.optional(Schema.Number)
  })
)
const setup = (feed?: FeedGate) => {
  const calls: unknown[] = []
  const answered: unknown[] = []
  const request: ReturnType<typeof sessionRequest> = async (chat, action, query, body) => {
    calls.push({ chat, action, query, body })
    if (action === "plugin-events") return { subscriptions: [] }
    if (action === "plugins")
      return [
        {
          id: project.id,
          name: "Fal",
          transport: "http",
          auth: "mcpOAuth",
          authType: "oauth",
          accounts: [],
          connectionState: "connected",
          tools: [{ name: "search_models", inputSchema: { type: "object" } }]
        }
      ]
    if (action === "navigation") return [agent]
    if (action === "archive" && chat === id.toUpperCase()) return { agentId: chat, archived: true }
    if (chat !== id) throw new HttpFailure(404, "Missing chat")
    if (action === "agent") return { agentId: id, state: "working", lastReply: "hello" }
    if (action === "queue" && Object(body).action === "edit")
      return { id: "q", sessionId: id, text: "changed", createdAt: "now", updatedAt: "now" }
    if (action === "queue" && Object(body).action === "reorder") return []
    if (action === "queue" && !body)
      return [{ id: "q", sessionId: id, text: "queued", createdAt: "now", updatedAt: "now" }]
    if (action === "prompt" || action === "queue")
      return { accepted: true, sessionId: id, delivered: "steered" }
    if (action === "transcript")
      return {
        items: [
          {
            id: "row",
            sessionId: id,
            role: "user",
            text: "hello",
            createdAt: "now",
            sequence: 1,
            updatedAt: "now",
            revision: 1,
            isGenerating: false,
            hasDetails: false
          }
        ],
        eventCursor: 2,
        hasMore: true,
        nextBefore: "earlier",
        hasNewer: false,
        stateUpdates: [],
        setupActivities: []
      }
    return { queued: true }
  }
  const dataDir = mkdtempSync(join(tmpdir(), "paired-gateway-"))
  const shell = runnerShell({ dataDir })
  onTestFinished(async () => {
    await shell.close()
    rmSync(dataDir, { recursive: true, force: true })
  })
  const tools = runnerMachineTools({
    bindings: openChatBindings(dataDir),
    shell,
    request,
    project,
    machine: { id: "runner", name: "Sandbox" },
    baseUrl: () => "http://localhost",
    savedSkills: async () => [],
    feed,
    plugins: (chat) => runnerPlugins(request, chat),
    checkouts: makeLocalCheckouts({
      gitEnvironment: async () => process.env,
      findPullRequest: async () => undefined
    })
  })
  const handle = runnerGateway(
    tools.invoke,
    async (body, _signal, from) => {
      answered.push({ path: JSON.parse(body).path, from })
      return { status: 200, body: JSON.stringify({ result: "stored" }) }
    },
    () => [presence],
    () => undefined
  )
  const call = async (tool: string, args: unknown = {}, from = peer, machineId = "server") => {
    const answer = Promise.withResolvers<{ status: number; result: unknown }>()
    let body = ""
    const channel: IncomingChannel = {
      channelId: "ch",
      peerId: "peer",
      peer: from,
      channelType: GATEWAY_CHANNEL_TYPE,
      params: undefined,
      flowControlRequested: false,
      send: (value) => {
        const frame = read(value)
        if (frame.kind === "chunk") body += frame.data
        if (frame.kind === "end")
          answer.resolve({ status: frame.status!, result: JSON.parse(body) })
      },
      sendBytes: () => undefined,
      deferInboundCredit: () => undefined,
      grantCredit: () => undefined,
      queuedOutboundBytes: () => 0,
      close: (reason) => answer.reject(new Error(reason)),
      onData: null,
      onBytes: null,
      onCredit: null,
      onOutboundDrain: null,
      onClosed: null
    }
    handle(channel)
    channel.onData!(
      {
        kind: "chunk",
        data: JSON.stringify({
          path: tool === "search" || tool.startsWith("fleet.") ? tool : "codevisor." + tool,
          args,
          origin: { machineId, sessionId: "source", machineName: "Mac" }
        })
      },
      0
    )
    channel.onData!({ kind: "end" }, 0)
    return answer.promise
  }
  return { calls, answered, call, invoke: tools.invoke }
}

it("binds remote agent calls to the authenticated machine and rejects arbitrary routes", async () => {
  const { calls, call } = setup()
  const args = { agentId: id }
  for (const from of [
    { ...peer, publicKey: "fake" },
    { ...peer, kind: "connected-agent" as const },
    { ...peer, deviceId: "unknown" }
  ])
    expect((await call("agents.status", args, from)).status).toBe(403)
  expect((await call("agents.status", args, peer, "other")).status).toBe(403)
  expect((await call("agents.status", { agentId: "../secrets" })).status).toBe(400)
  expect((await call("machine.exec", args)).status).toBe(404)
  expect(calls).toEqual([])
  expect((await call("agents.status", { agentId: crypto.randomUUID() })).status).toBe(404)
})
it.each([
  {
    order: { harness: "claude-code" },
    harness: "codex",
    taken: { harness: "claude-code", mode: "access:ask" }
  },
  { order: {}, harness: "codex", taken: { harness: "codex", mode: "access:ask" } },
  { order: {}, harness: "cursor", taken: { mode: "access:ask" } }
])(
  "starts an agent for another machine's $harness agent with its limit",
  async ({ order, harness, taken }) => {
    const { calls, call } = setup()
    const wanted = { title: "Review", prompt: "Review this" }
    const callerDefaults = { harness, configSelections: { mode: "access:ask" } }

    await call("agents.start", { ...wanted, ...order, callerDefaults })
    await call("agents.start", wanted)

    const started = calls.filter((made) => Object(made).action === "agents")
    expect(started.map((made) => Object(made).body)).toEqual([
      { ...wanted, ...taken, action: "start", checkout: "shared" },
      { ...wanted, action: "start", checkout: "shared" }
    ])
  }
)

it("exposes agent summaries, current state, transcript pages and queue over the gateway", async () => {
  const { call, calls } = setup()
  const args = { agentId: id }
  expect(await call("agents.list", { state: "working", label: "purpose=testing" })).toMatchObject({
    status: 200,
    result: { result: { items: [{ agentId: id, state: "working", harness: "codex" }] } }
  })
  expect(await call("agents.list", { project: "Elsewhere" })).toMatchObject({
    result: { result: { items: [] } }
  })
  expect(await call("agents.status", args)).toMatchObject({
    result: { result: { agentId: id, lastReply: "hello" } }
  })
  expect(await call("agents.debug.queue", args)).toMatchObject({
    result: { result: { items: [{ queueId: "q", agentId: id }] } }
  })
  expect(await call("agents.debug.transcript", { ...args, next: "a/b", limit: 10 })).toMatchObject({
    result: { result: { items: [{ itemId: "row", agentId: id }], next: "earlier" } }
  })
  expect(calls.at(-1)).toMatchObject({ query: "?before=a%2Fb&limit=10" })
})
it("uses verified sender identity and normal prompt and queue operations", async () => {
  const { calls, call } = setup()
  const args = { agentId: id }
  expect(
    await call("agents.message", {
      ...args,
      text: "do this",
      delivery: "steer",
      sentByAgentId: "spoof"
    })
  ).toMatchObject({ result: { result: { agentId: id, delivered: "steered" } } })
  expect(calls.at(-1)).toMatchObject({
    chat: id,
    action: "prompt",
    body: {
      text: "do this",
      delivery: "steer",
      sentByAgentId: "source",
      sentByAgentMachineId: "server"
    }
  })
  await call("agents.debug.queue_send_now", { ...args, queueId: "queued" })
  expect(calls.at(-1)).toMatchObject({ body: { action: "send-now", id: "queued" } })
  expect(
    await call("agents.debug.queue_update", {
      ...args,
      queueId: "q",
      text: "changed",
      action: "delete"
    })
  ).toMatchObject({ result: { result: { text: "changed", queueId: "q" } } })
  expect(calls.at(-1)).toMatchObject({ body: { action: "edit", id: "q" } })
  await call("agents.debug.queue_reorder", { ...args, queueItemIds: ["q"] })
  expect(calls.at(-1)).toMatchObject({ body: { action: "reorder", queueItemIds: ["q"] } })
  await call("agents.debug.queue_delete", { ...args, queueId: "q" })
  expect(calls.at(-1)).toMatchObject({ body: { action: "delete", id: "q" } })
  await call("agents.cancel", args)
  expect(calls.at(-1)).toMatchObject({ action: "cancel" })
  expect(await call("agents.archive", args)).toMatchObject({
    result: { result: { agentId: id.toUpperCase(), archived: true } }
  })
})

it("finds enabled sandbox plugins over the paired channel using the local workspace identity", async () => {
  const { call, calls } = setup()
  expect(await call("search", { query: "Fal", limit: 1 })).toMatchObject({
    status: 200,
    result: { result: { items: [{ path: project.id + ".search_models" }] } }
  })
  expect(calls.at(-1)).toMatchObject({ chat: id, action: "plugins", body: { action: "catalog" } })
})

it("describes every operation in the default Codevisor provider", async () => {
  const { invoke } = setup()
  const origin = { machineId: "runner", machineName: "Sandbox", sessionId: id }
  const signal = new AbortController().signal
  const provider = makeCodevisorProvider(
    () => "",
    async () => ""
  )
  for (const tool of provider.tools) {
    expect(await invoke("describe.tool", { path: tool.name }, origin, signal)).toEqual(tool)
  }
})

it("does not advertise local iPhone distribution operations in a sandbox", async () => {
  const { invoke } = setup()
  const origin = { machineId: "runner", machineName: "Sandbox", sessionId: id }
  const signal = new AbortController().signal
  const local = codevisorToolNames().filter((path) => path.startsWith("ios."))
  expect(local).toContain("ios.distribute")
  for (const path of local) {
    await expect(invoke("describe.tool", { path }, origin, signal)).rejects.toThrow(
      "Use a plugin tool path"
    )
  }
})

it("routes subscriptions through the calling Cloud chat and refuses a forged peer session", async () => {
  const { invoke, calls, call } = setup()
  const origin = { machineId: "runner", machineName: "Sandbox", sessionId: id }
  const signal = new AbortController().signal
  expect(await invoke("codevisor.events.subscriptions", {}, origin, signal)).toEqual({ items: [] })
  expect(calls).toEqual([
    { chat: id, action: "plugin-events", query: "", body: { action: "subscriptions" } }
  ])
  expect((await call("events.subscriptions", { sessionId: id })).status).toBe(403)
  expect(calls).toHaveLength(1)
})

const chatHere = { machineId: "runner", machineName: "Sandbox", sessionId: id }
const running = new AbortController().signal

it("offers the feed to its own chats only while the feed is on", async () => {
  let on = false
  const { invoke } = setup({ enabled: async () => on })
  const found = async () =>
    JSON.stringify(await invoke("search", { query: "feed post", limit: 20 }, chatHere, running))
  const guide = () => invoke("describe.skill", { name: "codevisor-feed" }, chatHere, running)

  expect(await found()).not.toContain("feed.post")
  expect(await guide()).toMatchObject({ isError: true })
  await expect(invoke("codevisor.feed.post", { text: "Hi" }, chatHere, running)).rejects.toThrow(
    "turned off"
  )

  on = true
  expect(await found()).toContain("feed.post")
  expect(await guide()).toMatchObject({ text: expect.stringContaining("feed.post") })
  expect(await invoke("describe.tool", { path: "feed.post" }, chatHere, running)).toMatchObject({
    name: "feed.post"
  })
})

it("keeps the feed tools from other machines even while the feed is on", async () => {
  const { call } = setup({ enabled: async () => true })

  expect(JSON.stringify(await call("search", { query: "feed post", limit: 20 }))).not.toContain(
    "feed.post"
  )
  expect((await call("feed.post", { text: "Hi" })).status).toBe(403)
})

it("hands other machines' feed changes to this sandbox's server, from paired machines only", async () => {
  const { answered, call } = setup()

  expect((await call(FLEET_FEED_PATH, {}, { ...peer, publicKey: "fake" })).status).toBe(403)
  expect((await call(FLEET_FEED_PATH, {}, peer, "other")).status).toBe(403)
  expect(answered).toEqual([])

  expect(await call(FLEET_FEED_PATH)).toEqual({ status: 200, result: { result: "stored" } })
  await call(FLEET_FEED_MEDIA_PATH)
  expect(answered).toEqual([
    { path: FLEET_FEED_PATH, from: peer },
    { path: FLEET_FEED_MEDIA_PATH, from: peer }
  ])
})
