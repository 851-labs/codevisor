import {
  FLEET_FEED_MEDIA_PATH,
  FLEET_FEED_PATH,
  PromptAcceptedResponse,
  UpdateQueuedPromptRequest,
  ReorderQueuedPromptsRequest,
  PromptQueueItem,
  SessionSummary,
  TranscriptPage,
  type AgentSummary,
  type CloudMachinePresence,
  type Project
} from "@codevisor/api"
import {
  gatewayChannelHandler,
  type ChannelPeer,
  type GatewayExchange
} from "@codevisor/cloud-client"
import { HttpFailure } from "@codevisor/machine-routes"
import { Schema } from "effect"
import { z } from "zod"

import type { MachineTool } from "./runner-machine-tools.js"
import type { sessionRequest } from "./session-routes.js"

const invocation = z.object({
  path: z.string(),
  args: z.record(z.string(), z.unknown()).default({}),
  origin: z.object({
    machineId: z.string().min(1),
    sessionId: z.string().min(1).max(200).optional()
  })
})
const filters = z.object({
  state: z.enum(["working", "waitingForUser", "errored", "idle"]).optional(),
  project: z.string().optional(),
  label: z.string().optional(),
  createdByAgentId: z.string().optional(),
  next: z.string().regex(/^\d+$/).optional()
})
const agent = z.object({ agentId: z.uuid() })
const delivery = z.enum(["steer", "queue"]).optional()
const page = z.object({ next: z.string().optional(), limit: z.int().min(1).max(200).optional() })
const queueItem = z.object({ queueId: z.string().min(1).max(200) })
const queueRecord = ({ id: queueId, sessionId: agentId, ...item }: PromptQueueItem) => ({
  queueId,
  agentId,
  ...item
})
const summary = (session: SessionSummary): AgentSummary => {
  const {
    id,
    title,
    harnessId,
    workspaceId,
    projectId,
    worktreeName,
    updatedAt,
    createdByAgentId,
    createdByAgentMachineId,
    labels,
    sidebarState
  } = session
  let state: AgentSummary["state"] = "idle"
  if (sidebarState === "inProgress") state = "working"
  if (sidebarState === "waitingForUser" || sidebarState === "errored") state = sidebarState
  return {
    agentId: id,
    title,
    state,
    harness: harnessId,
    workspaceId,
    projectId,
    worktreeName,
    updatedAt,
    createdByAgentId,
    createdByAgentMachineId,
    labels,
    ...(session.isArchived ? { archived: true } : {})
  }
}

export const listAgents = (
  project: Pick<Project, "id" | "name">,
  sessions: ReadonlyArray<AgentSummary>,
  input: Record<string, unknown>
) => {
  const args = filters.parse(input)
  const { project: target, label, createdByAgentId, state } = args
  const offset = Number(args.next ?? 0)
  if (!Number.isSafeInteger(offset)) throw new HttpFailure(400, "Invalid cursor")
  if (target && target !== project.id && target !== project.name) return { items: [] }
  const items = sessions
    .filter((item) => {
      if (state && item.state !== state) return false
      if (createdByAgentId && item.createdByAgentId !== createdByAgentId) return false
      if (!label) return true
      return Object.entries(item.labels ?? {}).some(
        ([key, value]) => label === key || label === key + "=" + value
      )
    })
    .toSorted((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))
  const end = offset + 50
  return { items: items.slice(offset, end), ...(end < items.length ? { next: String(end) } : {}) }
}

export const invokeAgent = async (
  project: Project,
  request: ReturnType<typeof sessionRequest>,
  { path, args, origin }: z.infer<typeof invocation>
) => {
  if (path === "codevisor.agents.list") {
    return listAgents(
      project,
      Schema.decodeUnknownSync(Schema.Array(SessionSummary))(
        await request(project.id, "navigation", "")
      ).map(summary),
      args
    )
  }
  if (!path.startsWith("codevisor.agents."))
    throw new HttpFailure(404, "This sandbox does not provide that tool")
  const { agentId: id } = agent.parse(args)
  switch (path) {
    case "codevisor.agents.status":
      return request(id, "agent", "")
    case "codevisor.agents.debug.state":
      return request(id, "detail", "")
    case "codevisor.agents.debug.transcript": {
      const { next, limit } = page.parse(args)
      const query = new URLSearchParams()
      if (next !== undefined) query.set("before", next)
      if (limit !== undefined) query.set("limit", String(limit))
      const result = Schema.decodeUnknownSync(TranscriptPage)(
        await request(id, "transcript", "?" + query.toString())
      )
      return {
        items: result.items.map(({ id: itemId, sessionId: agentId, ...item }) => ({
          itemId,
          agentId,
          ...item
        })),
        ...(result.hasMore ? { next: result.nextBefore } : {})
      }
    }
    case "codevisor.agents.debug.queue": {
      const queue = Schema.decodeUnknownSync(Schema.Array(PromptQueueItem))(
        await request(id, "queue", "")
      )
      return { items: queue.map(queueRecord) }
    }
    case "codevisor.agents.debug.queue_update": {
      const { queueId } = queueItem.parse(args)
      const body = Schema.decodeUnknownOption(UpdateQueuedPromptRequest)(args)
      if (body._tag === "None") throw new HttpFailure(400, "Invalid queue edit")
      return queueRecord(
        Schema.decodeUnknownSync(PromptQueueItem)(
          await request(id, "queue", "", { ...body.value, id: queueId, action: "edit" })
        )
      )
    }
    case "codevisor.agents.debug.queue_reorder": {
      const body = Schema.decodeUnknownOption(ReorderQueuedPromptsRequest)(args)
      if (body._tag === "None") throw new HttpFailure(400, "Invalid queue order")
      const queue = Schema.decodeUnknownSync(Schema.Array(PromptQueueItem))(
        await request(id, "queue", "", { ...body.value, action: "reorder" })
      )
      return { items: queue.map(queueRecord) }
    }
    case "codevisor.agents.debug.queue_delete": {
      const { queueId } = queueItem.parse(args)
      await request(id, "queue", "", { action: "delete", id: queueId })
      return { ok: true, status: 204 }
    }
    case "codevisor.agents.archive":
      return request(id.toUpperCase(), "archive", "", {})
    case "codevisor.agents.cancel":
      return request(id, "cancel", "", {})
    case "codevisor.agents.answer": {
      const { questionId, ...answer } = z
        .object({
          questionId: z.string().regex(/^[a-zA-Z0-9_:-]+$/),
          outcome: z.enum(["answered", "cancelled"]),
          answers: z.unknown().optional()
        })
        .parse(args)
      return request(id, "questions/" + encodeURIComponent(questionId) + "/answer", "", answer)
    }
    case "codevisor.agents.message": {
      const body = z.object({ text: z.string().min(1).max(1_000_000), delivery }).parse(args)
      const sender = origin.sessionId
        ? { sentByAgentId: origin.sessionId, sentByAgentMachineId: origin.machineId }
        : {}
      return accepted(await request(id, "prompt", "", { ...body, ...sender }))
    }
    case "codevisor.agents.debug.queue_send_now": {
      const { queueId } = queueItem.parse(args)
      return accepted(await request(id, "queue", "", { action: "send-now", id: queueId }))
    }
    default:
      throw new HttpFailure(404, "This sandbox does not provide that agent tool")
  }
}

const accepted = (value: unknown) => {
  const { sessionId, ...result } = Schema.decodeUnknownSync(PromptAcceptedResponse)(value)
  return { ...result, agentId: sessionId }
}

export type AnswerMachineCall = (
  body: string,
  signal: AbortSignal,
  peer: ChannelPeer
) => Promise<GatewayExchange>

const answeredByServer = new Set<string>([FLEET_FEED_PATH, FLEET_FEED_MEDIA_PATH])

export const runnerGateway = (
  machineTool: MachineTool,
  answerMachineCall: AnswerMachineCall,
  machines: () => ReadonlyArray<CloudMachinePresence> | undefined,
  log: (line: string) => void
) =>
  gatewayChannelHandler(async (body, signal, peer: ChannelPeer) => {
    try {
      const caller = machines()?.find(
        (m) => m.online && m.deviceId === peer.deviceId && m.publicKey === peer.publicKey
      )
      if (peer.kind !== "machine" || !caller)
        throw new HttpFailure(403, "Only a paired machine can call this sandbox")
      const call = invocation.parse(JSON.parse(body))
      if ((caller.serverId ?? "cloud:" + caller.deviceId) !== call.origin.machineId)
        throw new HttpFailure(403, "Machine identity mismatch")
      signal.throwIfAborted()
      if (answeredByServer.has(call.path)) return await answerMachineCall(body, signal, peer)

      const result = await machineTool(
        call.path,
        call.args,
        { ...call.origin, machineName: caller.name },
        signal
      )
      return { status: 200, body: JSON.stringify({ result }) }
    } catch (cause) {
      if (cause instanceof HttpFailure)
        return { status: cause.status, body: JSON.stringify({ error: { message: cause.message } }) }
      if (cause instanceof z.ZodError || cause instanceof SyntaxError)
        return {
          status: 400,
          body: JSON.stringify({ error: { message: "Invalid sandbox tool request" } })
        }
      throw cause
    }
  }, log)
