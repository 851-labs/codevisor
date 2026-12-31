import { randomUUID } from "node:crypto"

import { expect, it, onTestFinished, vi } from "vitest"
import { WebSocket } from "ws"

import { done } from "../runner/codex-scripts.mjs"
import { type JsonFields, parsed } from "./reading.js"
import type { StandInChat } from "./stand-in-chats.js"
import { greeting, PATIENCE, startSandbox, turnsEnded } from "./stand-in-sandbox.js"

type Sandbox = Awaited<ReturnType<typeof startSandbox>>
type Fields = JsonFields

const NEWEST = Number.MAX_SAFE_INTEGER
const CREATED = "2026-01-01T00:00:00.000Z"
const codex = greeting({ "": [done()] })

const summaryOf = (sandbox: Sandbox, chat: StandInChat, more: Fields = {}): Fields => ({
  id: chat.id,
  projectId: sandbox.project.id,
  workspaceId: "9651f972-80a8-4241-a51a-d51ceada3f6b",
  serverId: sandbox.deviceId,
  title: "Remember",
  harnessId: "codex",
  origin: "codevisor",
  createdAt: CREATED,
  ...more
})

const eventOf = (chat: StandInChat, id: number, more: Fields = {}): Fields => ({
  id,
  serverId: "",
  kind: "session.output",
  subjectId: chat.id,
  createdAt: CREATED,
  payload: {},
  ...more
})

const follow = async (sandbox: Sandbox, path: string) => {
  const heard: Array<Fields> = []
  let ending: number | undefined
  const socket = new WebSocket(sandbox.machine.url.replace("http:", "ws:") + path)
  socket.on("message", (data: Buffer) => heard.push(parsed<Fields>(data.toString())))
  socket.on("close", (code) => (ending = code))
  onTestFinished(() => socket.terminate())
  await new Promise((resolve, reject) => socket.once("open", resolve).once("error", reject))
  const until = (matches: (event: Fields) => boolean, count = 1) =>
    vi.waitFor(() => {
      const found = heard.filter(matches)
      if (found.length < count)
        throw new Error(
          `Heard only:\n${heard.map((event) => JSON.stringify(event).slice(0, 200)).join("\n")}`
        )
      return found[count - 1]
    }, PATIENCE)
  return { heard, until, ending: () => ending }
}

const ofKind = (kind: string) => (event: Fields) => event["kind"] === kind

it("shows the sandbox's own chat and project, and follows renames as they happen", async () => {
  const sandbox = await startSandbox({ codex })
  const chat = sandbox.chats.newChat()
  const session = summaryOf(sandbox, chat)
  let shown = [session]
  sandbox.chats.project.set("navigation", () => shown)

  expect((await sandbox.get("/v1/sessions")).body).toMatchObject([{ title: "Remember" }])
  expect((await sandbox.get("/v1/projects")).body).toMatchObject([
    { id: sandbox.project.id, name: "Shop" }
  ])
  expect((await sandbox.get("/v1/workspaces")).body).toMatchObject([
    { name: "Remember", rootDirectory: sandbox.folder }
  ])
  const navigation = await follow(sandbox, `/v1/events/socket?since=${NEWEST}`)
  await navigation.until(ofKind("keepalive"))

  const workspace = { name: "Garden", hasCustomName: true }
  sandbox.chats.project.set("rename-workspace", () => {
    shown = [{ ...session, title: "Garden", workspace, updatedAt: "2026-01-02T00:00:00.000Z" }]
    return shown[0]
  })
  const [{ id }] = (await sandbox.get("/v1/workspaces")).body
  expect(await sandbox.call("PATCH", `/v1/workspaces/${id}`, { name: " " })).toMatchObject({
    status: 400
  })
  expect(
    await sandbox.call("PATCH", `/v1/workspaces/${id.toUpperCase()}`, workspace)
  ).toMatchObject({ status: 200, body: { ...workspace, id } })
  const changed = await navigation.until(ofKind("navigation.changed"))
  expect(changed?.["payload"]).toMatchObject({
    workspaces: [workspace],
    sessions: [{ title: "Garden" }]
  })
})

it("tells the sidebar about chats that come and go", async () => {
  const sandbox = await startSandbox({ codex })
  const [main, extra] = [sandbox.chats.newChat(), sandbox.chats.newChat()]
  const first = summaryOf(sandbox, main)
  let shown = [first]
  sandbox.chats.project.set("navigation", () => shown)
  const navigation = await follow(sandbox, `/v1/events/socket?since=${NEWEST}`)
  await navigation.until(ofKind("keepalive"))

  shown = [first, summaryOf(sandbox, extra, { title: "Helper", createdByAgentId: main.id })]
  await sandbox.send(main, main.start)
  await sandbox.prompt(main, "hello")
  const added = await navigation.until((event) => event["payload"].sessions?.length === 2)
  expect(added?.["payload"].sessions.map(({ title }: Fields) => title).toSorted()).toEqual([
    "Helper",
    "Remember"
  ])

  shown = [first]
  await sandbox.prompt(main, "hello")
  const removed = await navigation.until(
    (event) => event["kind"] === "navigation.changed" && event["payload"].sessions.length === 1
  )
  expect(
    removed?.["payload"].deleted.map(({ table, id }: Fields) => [table, id.toUpperCase()])
  ).toEqual([
    ["sessions", extra.id],
    ["workspace_panes", extra.id]
  ])
  const lost = await follow(sandbox, "/v1/events/socket?since=5")
  await lost.until(ofKind("snapshot_required"))
})

it("catches a viewer up from its last event, streams new ones, and asks for a snapshot on gaps", async () => {
  const sandbox = await startSandbox({ codex })
  const chat = sandbox.chats.newChat()
  let revision = 3
  chat.answers.set("events", (_, query) => {
    const since = Number(query.get("since"))
    const next = since === 0 ? 2 : since + 1
    return { revision, events: next <= revision ? [eventOf(chat, next)] : [] }
  })
  const path = (since: number) => `/v1/sessions/${chat.id}/events/socket?since=${since}&sync=1`

  const viewer = await follow(sandbox, path(1))
  await viewer.until(ofKind("keepalive"))
  expect(viewer.heard.map(({ id, kind }) => [id, kind])).toEqual([
    [2, "session.output"],
    [3, "session.output"],
    [3, "keepalive"]
  ])

  revision = 4
  await sandbox.send(chat, chat.start)
  await sandbox.prompt(chat, "hello")
  expect(await viewer.until((event) => event["id"] === 4)).toEqual(eventOf(chat, 4))

  for (const since of [0, 9]) {
    const lost = await follow(sandbox, path(since))
    await lost.until(ofKind("snapshot_required"))
    await vi.waitFor(() => expect(lost.ending()).toBe(1000), PATIENCE)
  }
  const reconnected = await follow(sandbox, path(4))
  expect(await reconnected.until(() => true)).toMatchObject({
    id: 4,
    kind: "keepalive",
    subjectId: chat.id
  })
})

it.each([
  { method: "POST", route: "unread", action: "unread", status: 200 },
  { method: "DELETE", route: "plan-approval", action: "clear-plan-approval", status: 204 }
])(
  "relays $method $route and wakes the chat's viewers",
  async ({ method, route, action, status }) => {
    const sandbox = await startSandbox({ codex })
    const chat = sandbox.chats.newChat()
    const payload = { id: chat.id, unreadCount: 1, pendingPlanApproval: false }
    let revision = 0
    chat.answers.set("events", () => ({
      revision,
      events:
        revision === 1 ? [eventOf(chat, 1, { kind: "session.attention.updated", payload })] : []
    }))
    chat.answers.set(action, () => {
      revision = 1
      return payload
    })
    const viewer = await follow(sandbox, `/v1/sessions/${chat.id}/events/socket?since=0`)
    await viewer.until(ofKind("keepalive"))

    const answer = await sandbox.call(method, `/v1/sessions/${chat.id}/${route}`)

    expect(answer).toMatchObject({ status, body: status === 204 ? "" : payload })
    expect(await viewer.until(ofKind("session.attention.updated"))).toMatchObject({
      id: 1,
      payload
    })
  }
)

it("forwards reads and prompts with the sandbox's own credentials only", async () => {
  const sandbox = await startSandbox({ codex })
  const chat = sandbox.chats.newChat()
  chat.answers.set("prompt", () => ({ accepted: true, sessionId: chat.id }))
  chat.answers.set("transcript", (_, query) => ({ revision: 7, before: query.get("before") }))
  const item = randomUUID()
  const body = `transcript/${item}/body?key=tool%3Aa%2Fb&field=rawOutput&position=2`
  chat.answers.set(`transcript/${item}/body`, () => ({ revision: 8 }))

  const wanted = { text: "hello", clientActionId: randomUUID() }
  expect(await sandbox.call("POST", `/v1/sessions/${chat.id}/prompt`, wanted)).toMatchObject({
    status: 202,
    body: { accepted: true }
  })
  expect(chat.asked.findLast(({ action }) => action === "prompt")?.body).toEqual(wanted)
  expect(
    await sandbox.call("POST", `/v1/sessions/${chat.id}/prompt`, {
      ...wanted,
      sentByAgentId: "forged"
    })
  ).toMatchObject({ status: 403 })
  expect((await sandbox.get(`/v1/sessions/${chat.id}/transcript?before=2`)).body).toEqual({
    revision: 7,
    before: "2"
  })
  const read = await sandbox.get(`/v1/sessions/${chat.id}/${body}`)
  expect(read.headers.get("cache-control")).toBe("no-store")
  expect(chat.asked.at(-1)?.query).toBe(`?${body.split("?")[1]}`)
  expect(await sandbox.get(`/v1/sessions/${chat.id}/transcript/${item}/events`)).toMatchObject({
    status: 404
  })
  expect(await sandbox.get(`/v1/sessions/${randomUUID()}/transcript`)).toMatchObject({
    status: 404,
    body: { error: "No such chat" }
  })
  expect(await sandbox.call("POST", `/v1/sessions/${chat.id}/transfer`)).toMatchObject({
    status: 404
  })
})

it("describes itself and the pinned account before any chat exists", async () => {
  const sandbox = await startSandbox({ codex })
  expect((await sandbox.get("/v1/info")).body).toMatchObject({
    id: sandbox.deviceId,
    cloudDeviceId: sandbox.deviceId,
    name: "Box",
    kind: "remote"
  })
  expect((await sandbox.get("/v1/harnesses")).body).toMatchObject([
    {
      id: "codex",
      enabled: true,
      auth: {
        state: "authenticated",
        activeAccountId: "shared-main",
        accounts: [{ id: "shared-main", label: "Codevisor Cloud" }]
      }
    }
  ])
  const { body } = await sandbox.get("/v1/capabilities?harnessId=codex&config.model=gpt-b")
  expect(body.harnesses[0].configOptions.find(({ id }: Fields) => id === "model")).toMatchObject({
    currentValue: "gpt-b"
  })
  expect(JSON.stringify(body)).not.toContain("project-token")
  expect((await sandbox.get("/v1/capabilities?harnessId=opencode")).body).toEqual({ harnesses: [] })
  expect(await sandbox.call("PUT", "/v1/sync/mcps", {})).toMatchObject({ status: 403 })
  expect(sandbox.logOf("codex").some(({ method }) => method === "turn/start")).toBe(false)
})

it("reads the account's usage, and says when it can't", async () => {
  const limits = {
    rateLimits: {
      limitId: "codex",
      planType: "pro",
      primary: { usedPercent: 45, windowDurationMins: 300, resetsAt: 1_900_000_000 }
    }
  }
  const sandbox = await startSandbox({
    codex: { ...codex, responses: { "account/rateLimits/read": { result: limits } } }
  })
  const chat = sandbox.chats.newChat()
  await sandbox.send(chat, chat.start)
  await sandbox.prompt(chat, "hello")
  await turnsEnded(chat)

  expect((await sandbox.get(`/v1/sessions/${chat.id}/usage-limits`)).body).toMatchObject({
    state: "available",
    accountId: "shared-main",
    windows: [{ usedPercent: 45 }]
  })
  sandbox.cloud.answers.unshift(({ path }) =>
    path.startsWith("/api/machine/sandbox-credentials/") ? { status: 409, value: {} } : undefined
  )
  expect((await sandbox.get(`/v1/sessions/${chat.id}/usage-limits`)).body).toMatchObject({
    state: "unavailable",
    detail: expect.stringContaining("Reconnect")
  })
})
