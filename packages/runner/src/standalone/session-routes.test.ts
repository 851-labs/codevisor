import { CHAT_KEY_HEADER, NavigationSnapshot, NavigationDelta } from "@codevisor/api"
import { chatAddress, chatCipher, toBase64Url } from "@codevisor/cloud-crypto/chat-cipher"
import { makeLocalFiles } from "@codevisor/files"
import { serveMachineRoutes } from "@codevisor/machine-routes"
import { makeTerminalManager } from "@codevisor/terminal"
import { makeLocalCheckouts } from "@codevisor/worktrees"
import { Schema } from "effect"
import { expect, it, onTestFinished } from "vitest"

import type { ProjectRoutes } from "./managed-project.js"
import { runnerNavigation } from "./runner-navigation.js"
import { sessionRoutes } from "./session-routes.js"

const chatId = crypto.randomUUID().toUpperCase()
const key = new Uint8Array(32).fill(1)
const root = "/v1/sessions/" + chatId
const machine = "/api/machine/sessions/" + chatId

const event = (id: number) => ({
  id,
  subjectRevision: id,
  subjectId: chatId,
  serverId: "runner",
  createdAt: new Date(0).toISOString(),
  kind: "session.output",
  payload: { text: String(id) }
})

const serve = async (
  answer: (url: URL) => unknown,
  managed?: ProjectRoutes,
  deliver?: Parameters<typeof sessionRoutes>[3]
) => {
  const cipher = await chatCipher(key)
  const calls: Request[] = []
  const routes = sessionRoutes(
    {
      api: () => "https://cloud.example",
      apiKey: "machine",
      keyFor: (id) => {
        expect([chatId, managed?.project.id]).toContain(id)
        return toBase64Url(key)
      },
      fetch: async (url, init) => {
        const request = new Request(url, init)
        calls.push(request)
        const path = new URL(request.url)
        if (path.pathname === "/api/machine/chats/" + chatId + "/events")
          return Response.json({ through: 1 })
        const result = answer(path)
        if (result instanceof Response) return result
        return Response.json({
          sealed: await cipher.seal(
            chatAddress(path.pathname.split("/")[4]!, "session", path.pathname),
            JSON.stringify(result)
          )
        })
      }
    },
    async (_id, configId, save) => {
      await save()
      return { configId }
    },
    managed,
    deliver
  )
  const server = await serveMachineRoutes(
    {
      files: makeLocalFiles({ previewCache: "unused" }),
      checkouts: makeLocalCheckouts({
        gitEnvironment: () => Promise.resolve(process.env),
        findPullRequest: () => Promise.resolve(undefined)
      }),
      terminal: makeTerminalManager({}),
      sessionCwd: async () => undefined,
      ownedBranch: async () => undefined
    },
    routes
  )
  onTestFinished(server.close)
  const socketAt = (since: number, path = root) => {
    const socket = new WebSocket(
      server.baseUrl.replace("http:", "ws:") +
        path +
        "/events/socket?since=" +
        String(since) +
        "&sync=1"
    )
    const closed = new Promise<void>((resolve) => socket.addEventListener("close", () => resolve()))
    onTestFinished(async () => {
      if (socket.readyState === socket.OPEN) socket.close()
      await closed
    })
    const messages = new ReadableStream<unknown>({
      start(controller) {
        socket.addEventListener("message", (message) =>
          controller.enqueue(JSON.parse(String(message.data)))
        )
        socket.addEventListener("close", () => controller.close())
      }
    }).getReader()
    return async () => (await messages.read()).value
  }
  return { calls, socketAt, baseUrl: server.baseUrl, url: server.baseUrl + root, post: routes.post }
}

it.each([{}, { callerAgentId: crypto.randomUUID() }])(
  "archives a child by its app UUID without archiving its workspace with %j",
  async (body) => {
    const { calls, baseUrl } = await serve(() => ({ agentId: chatId, archived: true }))
    const response = await fetch(baseUrl + "/v1/agents/" + chatId.toLowerCase() + "/archive", {
      method: "POST",
      body: JSON.stringify(body)
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ agentId: chatId, archived: true })
    expect(new URL(calls[0]!.url).pathname).toBe(machine + "/archive")
    expect(await calls[0]!.json()).toEqual(body)
  }
)

it("forwards only session operations using the runner's credentials and preserves Cloud failures", async () => {
  const { calls, url } = await serve((path) => {
    if (path.pathname.endsWith("/transcript"))
      return Response.json({ error: "No such chat" }, { status: 404 })
    return { accepted: true, sessionId: chatId }
  })
  expect((await fetch(url + "/transfer", { method: "POST" })).status).toBe(404)
  expect((await fetch(url + "/prompt")).status).toBe(404)
  const prompt = { text: "hello", clientActionId: crypto.randomUUID() }
  const response = await fetch(url + "/prompt", {
    method: "POST",
    headers: { "x-api-key": "untrusted", cookie: "private" },
    body: JSON.stringify(prompt)
  })
  expect(response.status).toBe(202)
  expect(await response.json()).toEqual({ accepted: true, sessionId: chatId })
  expect(calls).toHaveLength(1)
  const [request] = calls
  expect(request!.url).toBe("https://cloud.example" + machine + "/prompt")
  expect(request!.headers.get(CHAT_KEY_HEADER)).toBe(toBase64Url(key))
  expect(request!.headers.get("x-api-key")).toBe("machine")
  expect(request!.headers.has("cookie")).toBe(false)
  expect(await request!.json()).toEqual(prompt)
  const missing = await fetch(url + "/transcript?before=2&limit=1")
  expect(missing.status).toBe(404)
  expect(await missing.json()).toEqual({ error: "No such chat" })
  expect(calls[1]?.url).toBe("https://cloud.example" + machine + "/transcript?before=2&limit=1")
})

it("forwards transcript details and body cursors only for supported reads", async () => {
  const item = crypto.randomUUID()
  const details = `/transcript/${item}/details?after=latest`
  const body = `/transcript/${item}/body?key=tool%3Aa%2Fb&field=rawOutput&position=2`
  const { calls, url } = await serve(() => ({ revision: 7 }))
  for (const path of [details, body]) {
    const response = await fetch(url + path)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({ revision: 7 })
  }
  expect((await fetch(url + details, { method: "POST" })).status).toBe(404)
  expect((await fetch(url + "/transcript/" + item + "/events")).status).toBe(404)
  expect(calls.map((request) => request.url)).toEqual([
    "https://cloud.example" + machine + details,
    "https://cloud.example" + machine + body
  ])
})

it("catches up from the last seen revision, streams committed uploads and requests a snapshot on gaps", async () => {
  let revision = 3
  const { socketAt, post } = await serve((url) => {
    const since = Number(url.searchParams.get("since"))
    const next = since === 0 ? 2 : since + 1
    return { revision, events: next <= revision ? [event(next)] : [] }
  })
  const receive = socketAt(1)
  expect(await receive()).toEqual(event(2))
  expect(await receive()).toEqual(event(3))
  expect(await receive()).toMatchObject({ id: 3, kind: "keepalive" })
  revision = 4
  await post(chatId, {
    journal: "j",
    after: 0,
    events: [{ seq: 1, kind: "session.output", payload: {} }]
  })
  expect(await receive()).toEqual(event(4))
  expect(await receive()).toMatchObject({ id: 4, kind: "keepalive" })
  expect(await socketAt(0)()).toMatchObject({ kind: "snapshot_required" })
  expect(await socketAt(5)()).toMatchObject({ kind: "snapshot_required" })
})

const managedWorkspace = () => {
  const projectId = crypto.randomUUID()
  const workspaceId = "9651f972-80a8-4241-a51a-d51ceada3f6b"
  const createdAt = "2026-01-01T00:00:00.000Z"
  const location = {
    id: projectId,
    projectId,
    serverId: "replacement",
    folderPath: "/repo",
    createdAt
  }
  const project = {
    id: projectId,
    name: "Repo",
    origin: "codevisor" as const,
    locations: [location],
    createdAt
  }
  const session = {
    id: chatId,
    projectId,
    workspaceId,
    serverId: "replacement",
    title: "Remember",
    harnessId: "codex",
    origin: "codevisor",
    createdAt
  }
  const managed: ProjectRoutes = {
    project,
    sandboxId: "box",
    prepareArchive: async () => undefined,
    discover: async () => undefined,
    validateOpen: () => undefined
  }
  return { managed, session, workspaceId, projectId }
}

it("reads the designated main chat after a rename even when a pre-rename read is in flight", async () => {
  const { managed, session } = managedWorkspace()
  const pending = Promise.withResolvers<unknown>()
  let source = pending.promise
  const navigation = runnerNavigation(managed.project, () => source)
  const url = new URL("http://runner/v1/workspaces")
  const before = navigation.discover(url)

  const workspace = { name: "Updated", hasCustomName: true }
  const earlier = { ...session, id: crypto.randomUUID(), title: "Earlier" }
  source = Promise.resolve([earlier, { ...session, title: workspace.name, workspace }])
  navigation.changed()
  const after = navigation.discover(url)
  pending.resolve([session])
  expect(await before).toMatchObject([{ name: session.title }])
  expect(await after).toMatchObject([{ ...workspace, mainSessionId: chatId }])
})

it("wakes the main chat and broadcasts a workspace rename even when only the custom flag changes", async () => {
  const { managed, session, projectId, workspaceId } = managedWorkspace()
  const workspace = { name: session.title, hasCustomName: true }
  const renamed = { ...session, workspace }
  const change = { ...event(1), kind: "session.updated", payload: session }
  const path = "/api/machine/sessions/" + projectId + "/rename-workspace"
  let saved = false
  const { baseUrl, calls, socketAt } = await serve((url) => {
    if (url.pathname.endsWith("/navigation")) return [saved ? renamed : session]
    if (url.pathname.endsWith("/events"))
      return { revision: Number(saved), events: saved ? [change] : [] }
    if (url.pathname !== path) throw new Error(url.pathname)
    saved = true
    return renamed
  }, managed)
  const readShell = socketAt(Number.MAX_SAFE_INTEGER, "/v1")
  const readChat = socketAt(0)
  expect(await readShell()).toMatchObject({ kind: "keepalive" })
  expect(await readChat()).toMatchObject({ kind: "keepalive", id: 0 })

  const patch = (body: unknown) =>
    fetch(baseUrl + "/v1/workspaces/" + workspaceId.toUpperCase(), {
      method: "PATCH",
      body: JSON.stringify(body)
    })
  expect((await patch({ name: " " })).status).toBe(400)
  expect((await patch({ ...workspace, isArchived: true })).status).toBe(400)
  const result = await patch({ ...workspace, workspaceId: "wrong" })
  expect(result.status).toBe(200)
  expect(await result.json()).toMatchObject({
    ...workspace,
    id: workspaceId,
    mainSessionId: chatId
  })
  expect(await calls.find((request) => request.url.endsWith(path))?.json()).toEqual({
    workspaceId,
    ...workspace
  })
  expect(await readChat()).toEqual(change)
  expect(await readShell()).toMatchObject({
    kind: "navigation.changed",
    payload: { sessions: [session], workspaces: [workspace] }
  })
  expect(await (await fetch(baseUrl + "/v1/sessions")).json()).toEqual([session])
})

it.each([
  { method: "POST", route: "unread", action: "unread", status: 200 },
  { method: "DELETE", route: "plan-approval", action: "clear-plan-approval", status: 204 }
])(
  "relays bodyless $method $route and wakes the session stream",
  async ({ method, route, action, status }) => {
    const payload = { id: chatId, unreadCount: 1, pendingPlanApproval: false }
    const change = { ...event(1), kind: "session.attention.updated", payload }
    let saved = false
    const { calls, socketAt, url } = await serve((path) => {
      if (path.pathname.endsWith("/events"))
        return { revision: Number(saved), events: saved ? [change] : [] }
      if (path.pathname !== machine + "/" + action) throw new Error(path.pathname)
      saved = true
      return payload
    })
    const receive = socketAt(0)
    expect(await receive()).toMatchObject({ kind: "keepalive", id: 0 })
    const result = await fetch(url + "/" + route, { method })
    expect(result.status).toBe(status)
    if (status === 204) expect(await result.text()).toBe("")
    else expect(await result.json()).toEqual(payload)
    expect(calls[1]?.method).toBe("POST")
    expect(await receive()).toEqual(change)
  }
)

it("projects the recovered chat into navigation and broadcasts later sidebar changes", async () => {
  const { managed, session, workspaceId, projectId } = managedWorkspace()
  let attached = true
  const child = {
    ...session,
    id: "6396460F-AAF4-4082-93ED-55C70CAD2C9F",
    createdByAgentId: chatId,
    isArchived: false
  }
  const children: Array<typeof child> = []
  const { baseUrl, url, socketAt, calls } = await serve((path) => {
    if (path.pathname.endsWith("/navigation")) return attached ? [session, ...children] : []
    return { accepted: true }
  }, managed)
  const snapshot = Schema.decodeUnknownSync(NavigationSnapshot)(
    await (await fetch(baseUrl + "/v1/navigation")).json()
  )
  expect(snapshot.workspaces).toMatchObject([
    {
      id: workspaceId,
      projectId,
      handle: "sandwich",
      mainSessionId: chatId,
      name: session.title,
      rootDirectory: "/repo"
    }
  ])
  expect(snapshot.panes).toMatchObject([
    { workspaceId, resourceId: chatId, resourceKind: "session" }
  ])
  expect(snapshot.sessions).toEqual([session])
  const patch = (isArchived: boolean) =>
    fetch(baseUrl + "/v1/workspaces/" + workspaceId.toUpperCase(), {
      method: "PATCH",
      body: JSON.stringify({ isArchived })
    })
  expect((await patch(false)).status).toBe(400)
  expect((await patch(true)).status).toBe(204)
  const archive = calls.find((c) => c.url.endsWith("/sandboxes/box/archive-workspace"))
  expect(archive?.headers.get("x-api-key")).toBe("machine")
  expect(await archive?.json()).toEqual({ workspaceId })
  expect(await (await fetch(baseUrl + "/v1/workspaces")).json()).toEqual(snapshot.workspaces)
  const read = socketAt(snapshot.eventCursor, "/v1")
  expect(await read()).toMatchObject({ kind: "keepalive" })
  session.title = "Renamed"
  const rename = { title: session.title, titleIntent: "rename" }
  const updated = await fetch(url, { method: "PATCH", body: JSON.stringify(rename) })
  expect(updated.status).toBe(200)
  expect(await calls.find((c) => c.url.endsWith(machine + "/update"))?.json()).toEqual(rename)
  const delta = await read()
  expect(delta).toMatchObject({
    kind: "navigation.changed",
    payload: { sessions: [{ id: chatId, title: "Renamed" }] }
  })
  const change = Schema.decodeUnknownSync(Schema.Struct({ payload: NavigationDelta }))(delta)
  expect(change.payload.eventCursor).toBeGreaterThan(snapshot.eventCursor)
  expect(await read()).toMatchObject({ kind: "keepalive", id: change.payload.eventCursor })
  expect(await socketAt(snapshot.eventCursor, "/v1")()).toMatchObject({ kind: "snapshot_required" })
  expect(await (await fetch(baseUrl + "/v1/events/cursor")).json()).toEqual({
    cursor: change.payload.eventCursor
  })
  children.push(child)
  expect(await (await fetch(baseUrl + "/v1/workspace-panes")).json()).toHaveLength(2)
  expect(await read()).toMatchObject({ kind: "navigation.changed" })
  child.isArchived = true
  expect(await (await fetch(baseUrl + "/v1/workspace-panes")).json()).toEqual([
    expect.objectContaining({ resourceId: chatId })
  ])
  expect(await read()).toMatchObject({
    kind: "navigation.changed",
    payload: { deleted: [{ table: "workspace_panes", id: child.id }], sessions: [session, child] }
  })
  children.pop()
  attached = false
  expect(await (await fetch(baseUrl + "/v1/sessions")).json()).toEqual([])
  expect(await read()).toMatchObject({
    kind: "navigation.changed",
    payload: {
      sessions: [],
      workspaces: [],
      panes: [],
      deleted: [
        { table: "sessions", id: chatId },
        { table: "sessions", id: child.id },
        { table: "workspace_panes", id: chatId },
        { table: "workspaces", id: workspaceId }
      ]
    }
  })
  attached = true
  expect(await (await fetch(baseUrl + "/v1/workspace-panes")).json()).toMatchObject([
    { resourceId: chatId, title: session.title }
  ])
  expect(await read()).toMatchObject({
    kind: "navigation.changed",
    payload: { sessions: [{ id: chatId }] }
  })
})

it("forwards native queue operations without letting the body override the route", async () => {
  const { calls, url } = await serve(() => [])
  const queue = url + "/queue"
  expect(await (await fetch(queue)).json()).toEqual([])
  await fetch(queue + "/x", {
    method: "PATCH",
    body: JSON.stringify({ text: "edit", id: "y", action: "delete" })
  })
  await fetch(queue, { method: "PATCH", body: JSON.stringify({ queueItemIds: ["x"] }) })
  await fetch(queue + "/x/send-now", { method: "POST", body: "{}" })
  await fetch(queue + "/x", { method: "DELETE" })
  expect(await Promise.all(calls.slice(1).map((c) => c.json()))).toEqual([
    { action: "edit", id: "x", text: "edit" },
    { action: "reorder", queueItemIds: ["x"] },
    { action: "send-now", id: "x" },
    { action: "delete", id: "x" }
  ])
})

it("forwards Codex settings to Cloud and invalidates the session", async () => {
  const config = { configId: "effort", value: "high" }
  const { calls, url } = await serve(() => ({
    configId: "effort",
    configSelections: { effort: "high" }
  }))
  const response = await fetch(url + "/config", { method: "POST", body: JSON.stringify(config) })
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({ configId: "effort" })
  expect(new URL(calls[0]!.url).pathname).toBe(machine + "/config")
  expect(await calls[0]!.json()).toEqual(config)
})

it("offers only live delivery actions to the current agent, ignoring caller-supplied turns", async () => {
  const { url, calls } = await serve(
    () => ({}),
    undefined,
    (id, submit) => {
      expect(id).toBe(chatId)
      return submit("live/turn")
    }
  )
  for (const [path, body] of [
    ["open", {}],
    ["prompt", { text: "first", delivery: "queue" }],
    ["prompt", { text: "second", delivery: "steer" }],
    ["queue/first/send-now", {}]
  ] as const) {
    const res = await fetch(url + "/" + path + "?steerTurn=wrong", {
      method: "POST",
      body: JSON.stringify(body)
    })
    expect(res.ok).toBe(true)
  }
  expect(calls.map((c) => new URL(c.url).search)).toEqual([
    "?supportsSteering=1",
    "",
    "?steerTurn=live%2Fturn",
    "?steerTurn=live%2Fturn"
  ])
})
