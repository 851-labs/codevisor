import { CHAT_KEY_HEADER } from "@codevisor/api"
import { chatAddress, chatCipher, toBase64Url } from "@codevisor/cloud-crypto/chat-cipher"
import { makeLocalFiles } from "@codevisor/files"
import { serveMachineRoutes } from "@codevisor/machine-routes"
import { makeTerminalManager } from "@codevisor/terminal"
import { makeLocalCheckouts } from "@codevisor/worktrees"
import { expect, it, onTestFinished } from "vitest"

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

const serve = async (answer: (url: URL) => unknown) => {
  const cipher = await chatCipher(key)
  const calls: Request[] = []
  const routes = sessionRoutes({
    api: () => "https://cloud.example",
    apiKey: "machine",
    keyFor: (id) => {
      expect(id).toBe(chatId)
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
          chatAddress(chatId, "session", path.pathname),
          JSON.stringify(result)
        )
      })
    }
  })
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
  const socketAt = (since: number) => {
    const socket = new WebSocket(
      server.baseUrl.replace("http:", "ws:") +
        root +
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
  return { calls, socketAt, url: server.baseUrl + root, post: routes.post }
}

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
