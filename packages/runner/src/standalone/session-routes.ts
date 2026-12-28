import {
  ArchiveAgentRequest,
  ArchivedAgent,
  CHAT_KEY_HEADER,
  EventEnvelope,
  ReorderQueuedPromptsRequest,
  SetConfigRequest,
  UpdateSessionRequest,
  UpdateQueuedPromptRequest
} from "@codevisor/api"
import { chatAddress, chatCipher, fromBase64Url } from "@codevisor/cloud-crypto/chat-cipher"
import {
  HttpFailure,
  readJson,
  readSchema,
  stringField,
  writeJson,
  type MachineSessionRoutes
} from "@codevisor/machine-routes"
import { Schema } from "effect"

import type { ChatCommands } from "./chat-commands.js"
import { chatUploadClient, type UploadClientOptions } from "./chat-upload-client.js"
import type { PostChatBatch } from "./chat-uploads.js"
import type { ProjectRoutes } from "./managed-project.js"
import { runnerNavigation } from "./runner-navigation.js"

const eventPage = Schema.decodeUnknownSync(
  Schema.Struct({
    revision: Schema.Number,
    events: Schema.Array(EventEnvelope)
  })
)

export const sessionRequest =
  (options: UploadClientOptions) =>
  async (id: string, action: string, query: string, body?: unknown): Promise<unknown> => {
    const path = `/api/machine/sessions/${id}/${action}`
    const key = options.keyFor(id)
    const response = await (options.fetch ?? fetch)(options.api() + path + query, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "x-api-key": options.apiKey,
        [CHAT_KEY_HEADER]: key,
        "content-type": "application/json"
      },
      redirect: "error",
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(options.timeoutMs ?? 30_000)
    })
    const result: unknown = await response.json().catch(() => undefined)
    if (!response.ok)
      throw new HttpFailure(
        response.status,
        stringField(result, "error") ?? "Cloud couldn't open this session"
      )
    const sealed = stringField(result, "sealed")
    if (!sealed) throw new HttpFailure(502, "Missing session response from Cloud")
    const cipher = await chatCipher(fromBase64Url(key))
    return JSON.parse(await cipher.open(chatAddress(id, "session", path), sealed))
  }

type SessionSocket = Parameters<MachineSessionRoutes["events"]>[2]
type Watchers = Map<string, Set<() => void>>

const attachEvents = (
  watchers: Watchers,
  request: ReturnType<typeof sessionRequest>,
  id: string,
  since: number,
  socket: SessionSocket
) => {
  let cursor = since
  let reading = false
  let pending = false
  const send = (frame: unknown) => {
    if (socket.bufferedAmount > 4 * 1024 * 1024) {
      socket.close(1013, "Reconnect to catch up")
      return
    }
    socket.send(JSON.stringify(frame))
  }
  const marker = (kind: string) =>
    send({
      id: cursor,
      serverId: "",
      kind,
      subjectId: id,
      createdAt: new Date().toISOString(),
      payload: {}
    })
  const snapshot = () => {
    marker("snapshot_required")
    socket.close()
  }
  const replay = async () => {
    reading = true
    while (pending && socket.readyState === socket.OPEN) {
      pending = false
      const page = eventPage(await request(id, "events", "?since=" + String(cursor)))
      if (socket.readyState !== socket.OPEN) return
      if (cursor === Number.MAX_SAFE_INTEGER) cursor = page.revision
      if (cursor > page.revision || (cursor < page.revision && !page.events.length))
        return snapshot()
      for (const event of page.events) {
        if (event.id !== cursor + 1 || event.subjectId !== id) return snapshot()
        send(event)
        if (socket.readyState !== socket.OPEN) return
        cursor = event.id
      }
      if (cursor < page.revision) pending = true
    }
    if (socket.readyState === socket.OPEN) marker("keepalive")
    reading = false
  }
  const wake = () => {
    pending = true
    if (!reading) void replay().catch(() => socket.close(1011, "Couldn't read chat events"))
  }
  const listeners = watchers.get(id) ?? new Set<() => void>()
  listeners.add(wake)
  watchers.set(id, listeners)
  const timer = setInterval(wake, 30_000)
  socket.once("close", () => {
    clearInterval(timer)
    listeners.delete(wake)
    if (!listeners.size) watchers.delete(id)
  })
  wake()
}

interface SessionRoutes extends MachineSessionRoutes {
  readonly agentRequest: ReturnType<typeof sessionRequest>
  readonly post: PostChatBatch
}

const postRoute =
  /^\/v1\/sessions\/([a-f0-9-]+)\/(open|prompt|config|cancel|read|questions\/[^/]+\/answer)$/i
const getRoute = /^\/v1\/sessions\/([a-f0-9-]+)\/(transcript(?:\/[^/]+\/(?:details|body))?|queue)$/i
const queueRoute = /^\/v1\/sessions\/([a-f0-9-]+)\/queue(?:\/([^/]+)(\/send-now)?)?$/i

const workspaceRoute = /^\/v1\/workspaces\/([a-f0-9-]+)$/i
const archiveRoute = /^\/v1\/agents\/([a-f0-9-]+)\/archive$/i
const agentRoute = /^\/v1\/agents\/([a-f0-9-]+)$/i
const sessionRoute = /^\/v1\/sessions\/([a-f0-9-]+)$/i
const configResponse = Schema.decodeUnknownSync(
  Schema.Struct({ configSelections: Schema.Record(Schema.String, Schema.String) })
)
const archiveWorkspace = async (
  options: UploadClientOptions,
  sandboxId: string,
  workspaceId: string
) => {
  const url =
    options.api() + "/api/machine/sandboxes/" + encodeURIComponent(sandboxId) + "/archive-workspace"
  const response = await (options.fetch ?? fetch)(url, {
    method: "POST",
    headers: { "x-api-key": options.apiKey, "content-type": "application/json" },
    body: JSON.stringify({ workspaceId }),
    redirect: "error",
    signal: AbortSignal.timeout(options.timeoutMs ?? 30_000)
  })
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => undefined)
    throw new HttpFailure(
      response.status,
      stringField(body, "error") ?? "Couldn't archive this sandbox"
    )
  }
}

export const sessionRoutes = (
  options: UploadClientOptions,
  configure: ChatCommands["configure"],
  managed?: ProjectRoutes,
  deliver?: ChatCommands["deliver"],
  retire?: ChatCommands["retire"]
): SessionRoutes => {
  const request = sessionRequest(options)
  const navigation =
    managed &&
    runnerNavigation(managed.project, () => request(managed.project.id, "navigation", ""))
  const post = chatUploadClient(options)
  const watchers: Watchers = new Map()
  const changed = (id: string) => {
    navigation?.changed()
    for (const wake of watchers.get(id) ?? []) wake()
  }
  const agentRequest: ReturnType<typeof sessionRequest> = async (id, action, query, body) => {
    if (body === undefined || action === "claude-token") return request(id, action, query, body)
    if (action === "agents" && ["status", "list"].includes(stringField(body, "action") ?? ""))
      return request(id, action, query, body)
    const queueAction = action === "queue" && stringField(body, "action")
    const live =
      (action === "prompt" && stringField(body, "delivery") === "steer") ||
      queueAction === "send-now" ||
      queueAction === "delete"
    let result
    if (deliver && live)
      result = await deliver(id, (turn, withdrawn) =>
        request(
          id,
          action,
          turn ? "?steerTurn=" + encodeURIComponent(turn) : "",
          withdrawn ? { action: "delete", id: stringField(body, "id"), withdrawn } : body
        )
      )
    else result = await request(id, action, query, body)
    if (action === "archive") {
      const { agentId, archived } = Schema.decodeUnknownSync(ArchivedAgent)(result)
      if (archived) {
        changed(agentId)
        await retire?.(agentId)
      }
      return result
    }
    changed(id)
    return result
  }
  return {
    agentRequest,
    ...(navigation && { shellEvents: navigation.shellEvents }),
    async post(id, batch) {
      const result = await post(id, batch)
      if (result.kind === "committed") changed(id)
      return result
    },
    async request(req, response, url) {
      if (managed && req.method === "GET") {
        const result = (await navigation?.discover(url)) ?? (await managed.discover(url))
        if (result !== undefined) {
          response.setHeader("Cache-Control", "no-store")
          writeJson(response, 200, result)
          return true
        }
      }
      const archive = archiveRoute.exec(url.pathname)
      if (archive && req.method === "POST") {
        const body = await readSchema(req, ArchiveAgentRequest)
        const result = await agentRequest(archive[1]!.toUpperCase(), "archive", "", body)
        writeJson(response, 200, result)
        return true
      }
      const patch = sessionRoute.exec(url.pathname)
      const agent = agentRoute.exec(url.pathname)
      const readId = agent?.[1] ?? patch?.[1]
      if (readId && req.method === "GET") {
        const result = await request(readId, agent ? "agent" : "detail", url.search)
        response.setHeader("Cache-Control", "no-store")
        writeJson(response, 200, result)
        return true
      }
      if (patch && req.method === "PATCH") {
        const update = await readSchema(req, UpdateSessionRequest)
        const result = await request(patch[1]!, "update", "", update)
        navigation?.changed()
        response.setHeader("Cache-Control", "no-store")
        writeJson(response, 200, result)
        return true
      }
      const workspace = workspaceRoute.exec(url.pathname)
      if (managed && workspace && req.method === "PATCH") {
        await readSchema(req, Schema.Struct({ isArchived: Schema.Literal(true) }))
        await managed.prepareArchive()
        await archiveWorkspace(options, managed.sandboxId, workspace[1]!.toLowerCase())
        writeJson(response, 204, undefined)
        return true
      }
      const queue = queueRoute.exec(url.pathname)
      if (queue && req.method !== "GET") {
        const [, session, item, now] = queue
        const id = item && decodeURIComponent(item)
        let change
        if (now && req.method === "POST") change = { action: "send-now", id }
        else if (!now && id && req.method === "DELETE") change = { action: "delete", id }
        else if (!now && req.method === "PATCH" && id) {
          const edit = await readSchema(req, UpdateQueuedPromptRequest)
          change = { ...edit, action: "edit", id }
        } else if (!id && req.method === "PATCH") {
          const reorder = await readSchema(req, ReorderQueuedPromptsRequest)
          change = { ...reorder, action: "reorder" }
        } else return false
        const result = await agentRequest(session!, "queue", "", change)
        response.setHeader("Cache-Control", "no-store")
        writeJson(response, req.method === "DELETE" ? 204 : 200, result)
        return true
      }
      const route = req.method === "POST" ? postRoute : getRoute
      const match = route.exec(url.pathname)
      if (!match || (req.method !== "POST" && req.method !== "GET")) return false
      const [, id, action] = match
      if (action === "config") {
        const setting = await readSchema(req, SetConfigRequest)
        const result = await configure(id!, setting.configId, async () => {
          const saved = configResponse(await request(id!, action, "", setting))
          return saved.configSelections
        })
        changed(id!)
        response.setHeader("Cache-Control", "no-store")
        writeJson(response, 200, result)
        return true
      }
      let body: unknown
      if (req.method === "POST") body = await readJson(req)
      if (action === "open") managed?.validateOpen(body)
      let result
      if (action === "prompt") {
        if (stringField(body, "sentByAgentMachineId") || stringField(body, "sentByAgentId"))
          throw new HttpFailure(403, "Remote senders must use the machine channel")
        result = await agentRequest(id!, action, "", body)
      } else if (action === "open" && deliver)
        result = await request(id!, action, "?supportsSteering=1", body)
      else result = await request(id!, action!, req.method === "GET" ? url.search : "", body)
      if (action === "open" || action === "read") navigation?.changed()
      response.setHeader("Cache-Control", "no-store")
      writeJson(response, action === "prompt" ? 202 : 200, result)
      return true
    },
    events: (id, since, socket) => attachEvents(watchers, request, id, since, socket)
  }
}
