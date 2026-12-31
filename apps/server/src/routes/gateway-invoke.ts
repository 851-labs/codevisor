import type { ServerResponse } from "node:http"

import {
  FLEET_AGENTS_ARCHIVED_PATH,
  FLEET_AGENTS_MOVED_PATH,
  FLEET_EXEC_CONTROL_PATH,
  FLEET_EXEC_TASK_PATH,
  FLEET_FEED_MEDIA_PATH,
  FLEET_FEED_PATH,
  FLEET_MIRROR_PATH,
  FLEET_SANDBOX_CHATS_PATH,
  FLEET_SANDBOX_ACTION_PATH,
  FLEET_SESSION_EVENT_PATH,
  FLEET_THREAD_MESSAGE_PATH,
  FLEET_UPLOAD_FILES_PATH,
  FLEET_BOT_IMPORT_PATH,
  FLEET_BOTS_PATH,
  isFleetPath
} from "@codevisor/api"
import type { GatewayOrigin } from "@codevisor/mcp"

import { receiveFeedChange } from "../feed/feed-changes.js"
import { readFleetMedia } from "../feed/feed-media.js"
import { FLEET_SANDBOX_AGENT } from "../infra/sandbox-agent-start.js"
import { failureMessage, HttpFailure, readJson, writeJson } from "../server-context.js"
import { receiveBotImport } from "./bot-import.js"
import { receiveBotRoster } from "./bot-roster.js"
import { receiveSandboxAgent } from "./bot-sandbox-agents.js"
import { receiveAgentsArchived } from "./fleet-agents-archived.js"
import { receiveAgentsMoved } from "./fleet-agents-moved.js"
import { fleetCall, invokeForFleet } from "./fleet-calls.js"
import {
  receiveExecControl,
  receiveExecTask,
  receiveMirrorAction,
  receiveUploadFiles
} from "./fleet-machine-files.js"
import { receiveSandboxAction } from "./fleet-sandbox-actions.js"
import { receiveSessionEvent } from "./fleet-session-events.js"
import { receiveThreadMessage } from "./fleet-thread-messages.js"
import { routeMachineEnrollment } from "./machines.js"
import type { RouteContext } from "./route-context.js"
import { receiveSandboxChats } from "./sandbox-chats.js"

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const optionalString = (value: unknown): value is string | undefined =>
  value === undefined || typeof value === "string"

const parseOrigin = (value: unknown): GatewayOrigin | undefined => {
  if (!isRecord(value)) return undefined
  const { machineId, machineName, ...rest } = value
  if (typeof machineId !== "string" || machineId === "" || typeof machineName !== "string") {
    return undefined
  }
  if (!OPTIONAL_ORIGIN_FIELDS.every((field) => optionalString(rest[field]))) return undefined
  const optional = OPTIONAL_ORIGIN_FIELDS.filter((field) => rest[field] !== undefined).map(
    (field) => [field, rest[field]]
  )
  return { machineId, machineName, ...Object.fromEntries(optional) }
}

const OPTIONAL_ORIGIN_FIELDS = [
  "sessionId",
  "sessionTitle",
  "botId",
  "createdByAgentId",
  "createdByAgentMachineId",
  "clientId"
] as const

const writeError = (
  response: ServerResponse,
  status: number,
  error: { message: string; code?: unknown; details?: unknown }
): void => {
  writeJson(response, status, {
    error: {
      message: error.message,
      ...(typeof error.code === "string" ? { code: error.code } : {}),
      ...(isRecord(error.details) ? { details: error.details } : {})
    }
  })
}

const answerSandboxAction = async (
  response: ServerResponse,
  receive: () => Promise<unknown>
): Promise<void> => {
  try {
    writeJson(response, 200, { result: await receive() })
  } catch (cause) {
    writeError(response, cause instanceof HttpFailure ? cause.status : 500, {
      message: failureMessage(cause),
      code: cause instanceof HttpFailure ? cause.code : undefined
    })
  }
}

export const routeGatewayInvoke = async (route: RouteContext): Promise<boolean> => {
  const { services, routeState, request, response, url } = route
  if (request.method === "GET" && url.pathname === "/v1/machines") {
    if (services.machines === undefined) throw new HttpFailure(501, "Machines unavailable")
    writeJson(response, 200, { machines: await services.machines.list() })
    return true
  }
  if (await routeMachineEnrollment(services, request, response, url)) return true
  if (request.method !== "POST" || url.pathname !== "/v1/gateway/invoke") return false
  const mcp = services.mcp
  if (mcp === undefined) {
    writeError(response, 501, { message: "This machine has no MCP gateway" })
    return true
  }
  const body = await readJson(request).catch(() => undefined)
  const origin = isRecord(body) ? parseOrigin(body.origin) : undefined
  if (!isRecord(body) || typeof body.path !== "string" || body.path === "" || !origin) {
    writeError(response, 400, {
      message: "Expected { path, args, origin: { machineId, machineName } }"
    })
    return true
  }
  const path = body.path
  const call = fleetCall(services, request, origin)
  if (call.fromConnectedAgent && isFleetPath(path)) {
    writeError(response, 403, { message: "Connected agents can only call tools" })
    return true
  }
  if (path === FLEET_SESSION_EVENT_PATH) {
    const delivered = await receiveSessionEvent(services, routeState, call, body.args)
    writeJson(response, 200, { result: { delivered } })
    return true
  }
  if (path === FLEET_THREAD_MESSAGE_PATH) {
    await answerSandboxAction(response, async () => ({
      delivered: await receiveThreadMessage(route, call, body.args)
    }))
    return true
  }
  if (path === FLEET_FEED_PATH) {
    await answerSandboxAction(response, () => receiveFeedChange(route, call, body.args))
    return true
  }
  if (path === FLEET_FEED_MEDIA_PATH) {
    await answerSandboxAction(response, () => readFleetMedia(services, call, body.args))
    return true
  }
  if (path === FLEET_AGENTS_ARCHIVED_PATH) {
    await answerSandboxAction(response, () => receiveAgentsArchived(route, call, body.args))
    return true
  }
  if (path === FLEET_BOTS_PATH) {
    await answerSandboxAction(response, () => receiveBotRoster(route, call, body.args))
    return true
  }
  if (path === FLEET_BOT_IMPORT_PATH) {
    await answerSandboxAction(response, () => receiveBotImport(route, call, body.args))
    return true
  }
  if (path === FLEET_SANDBOX_CHATS_PATH) {
    await answerSandboxAction(response, () => receiveSandboxChats(route, call, body.args))
    return true
  }
  if (path === FLEET_AGENTS_MOVED_PATH) {
    await answerSandboxAction(response, () => receiveAgentsMoved(route, call, body.args))
    return true
  }
  if (path === FLEET_SANDBOX_AGENT) {
    await answerSandboxAction(response, () => receiveSandboxAgent(route, call, body.args))
    return true
  }
  if (path === FLEET_SANDBOX_ACTION_PATH) {
    await answerSandboxAction(response, () => receiveSandboxAction(services, call, body.args))
    return true
  }
  if (path === FLEET_MIRROR_PATH) {
    await answerSandboxAction(response, () => receiveMirrorAction(services, call, body.args))
    return true
  }
  if (path === FLEET_EXEC_CONTROL_PATH) {
    await answerSandboxAction(response, () => receiveExecControl(services, call, body.args))
    return true
  }
  if (path === FLEET_UPLOAD_FILES_PATH) {
    await answerSandboxAction(response, () => receiveUploadFiles(services, call, body.args))
    return true
  }
  if (path === FLEET_EXEC_TASK_PATH) {
    await answerSandboxAction(response, async () => receiveExecTask(routeState, call, body.args))
    return true
  }
  if (isFleetPath(path)) {
    writeError(response, 404, { message: `Unknown fleet call: ${path}` })
    return true
  }
  const controller = new AbortController()
  response.once("close", () => {
    if (!response.writableFinished) controller.abort(new Error("the calling machine cancelled"))
  })
  try {
    const result = await invokeForFleet(services, call, (callerAgentTicket) =>
      mcp.invokeRemoteGatewayCall(call.origin, path, body.args, {
        signal: controller.signal,
        ...(callerAgentTicket === undefined ? {} : { callerAgentTicket })
      })
    )
    writeJson(response, 200, { result: result ?? null })
  } catch (cause) {
    const failure = isRecord(cause) ? cause : {}
    writeError(
      response,
      cause instanceof Error && cause.name === "CodeExecutionToolError" ? 422 : 500,
      {
        message: failureMessage(cause),
        code: failure.code,
        details: failure.details
      }
    )
  }
  return true
}
