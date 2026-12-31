import { validAttentionChange } from "./attention.mjs"
import { readBotSources } from "./bot-quotes.mjs"
import { fieldId, parameterText } from "./capability-fields.mjs"
import { feedMutation } from "./feed-actions.mjs"
import { pluginMutation } from "./plugin-launch.mjs"
import { validId } from "./records.mjs"
import { relativeMutation } from "./relative-menu.mjs"
import { directoryWrite } from "./remote-directories.mjs"
import { workspaceNameChange } from "./rename-workspace.mjs"
import { validSandboxStart } from "./sandbox-request.mjs"
import { Selections } from "./staging.mjs"
import { taskStop } from "./task-paths.mjs"
import { MissingAttachment, validAttachments } from "./upload-rules.mjs"
import { voiceMutation } from "./voice-calls.mjs"
import { publicStep } from "./working-plan.mjs"

export async function checkedData(port, path, stop, bodyDeadline) {
  if (bodyDeadline instanceof AbortSignal) {
    const signal = AbortSignal.any([stop, bodyDeadline])
    return read(port, path, 64 * 1024, signal, true).catch(() => undefined)
  }
  const ms = path.startsWith("capabilities") ? 45000 : 7000
  const signal = AbortSignal.any([stop, AbortSignal.timeout(ms)])
  let limit = 16 * 1024 * 1024
  if (path === "sync/settings") limit = 1024 * 1024
  if (path === "projects/clone-settings") limit = 16384
  if (path === "storage") return read(port, path, 512 * 1024, signal, true)
  return read(port, path, limit, signal)
}

export async function read(
  port,
  route,
  limit = 16 * 1024 * 1024,
  signal = AbortSignal.timeout(5000),
  exact = false
) {
  const response = await fetch("http://127.0.0.1:" + port + "/v1/" + route, {
    redirect: "error",
    signal
  })
  const setup = /^projects\/[a-z0-9_-]+\/worktree-setups\/[a-z0-9_-]+$/i.test(route)
  if (!response.ok || ((exact || setup) && response.status !== 200)) {
    await response.body?.cancel()
    const error = new Error("Worktree request failed")
    if (setup || route === "storage" || route === "updates/run" || route.startsWith("feed/posts/"))
      error.status = response.status
    throw error
  }
  return readJson(response, limit, exact)
}

export async function readJson(response, limit, exact = false) {
  const chunks = []
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.byteLength
    if (bytes > limit) throw new Error("Worktree response too large")
    chunks.push(chunk)
  }
  const bytesRead = Buffer.concat(chunks)
  return JSON.parse(
    exact ? new TextDecoder("utf-8", { fatal: true }).decode(bytesRead) : bytesRead.toString("utf8")
  )
}

export async function readChat(session, current, scope) {
  const positions = scope?.positions
  const bot = scope === "bot" || scope === "agent" || !!positions
  const [navigation, queue, page, bots, sources] = await Promise.all([
    current("navigation"),
    current(session + "/queue"),
    current(session),
    bot ? current("bots") : undefined,
    positions ? readBotSources(session, positions, current) : undefined
  ])
  return { navigation, queue, page, ...(bot && { bots }), ...(positions && { positions, sources }) }
}

export class UnsentPrompt extends Error {}

export function chatReader(record, stop, checkMachine) {
  return async function checkedChat(id, scope) {
    stop.signal.throwIfAborted()
    await checkMachine()
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(7000)])
    const get = (path) => read(record.port, path, undefined, signal)
    const snapshot = await readChat("sessions/" + id, get, scope)
    await checkMachine()
    signal.throwIfAborted()
    return snapshot
  }
}

export function worktreeWriter(record, live, stop, checkMachine) {
  return sessionWriter(
    live,
    stop,
    checkMachine,
    (path, signal) => read(record.port, path, undefined, signal),
    (path, request) => fetch("http://127.0.0.1:" + record.port + "/v1/" + path, request)
  )
}

export function sessionWriter(live, stop, checkMachine, current, send) {
  return async function write(method, path, body, validate, scope) {
    if (!live) throw new Error("Read-only worktree")
    stop.signal.throwIfAborted()
    if (typeof path !== "string") throw new Error("Invalid chat action")

    let mutation
    const remove = method === "DELETE" && /^bots\/[a-z0-9_-]{1,128}$/i.test(path)
    const renaming = scope === "workspace-name"
    const attention = scope === "attention"
    const relative = scope === "relative"
    const sandbox = scope === "sandbox"
    if (sandbox || path === "sandboxes") {
      if (
        !sandbox ||
        path !== "sandboxes" ||
        method !== "POST" ||
        live !== true ||
        typeof validate !== "function" ||
        !validSandboxStart(body)
      )
        throw new Error("Invalid sandbox setup")
      mutation = { payload: jsonPayload(body), status: 202 }
    } else if (scope === "remote-project") {
      if (live !== true || typeof validate !== "function" || !directoryWrite(method, path, body))
        throw new Error("Invalid remote project")
      mutation = { payload: { ...jsonPayload(body), remoteFolders: true }, status: 201 }
    } else if (scope === "feed" || path.startsWith("feed/")) {
      if (scope !== "feed" || live !== true || typeof validate !== "function")
        throw new Error("Invalid Feed request")
      mutation = feedMutation(method, path, body)
    } else if (renaming || attention) {
      const valid = renaming ? workspaceNameChange : validAttentionChange
      if (live !== true || typeof validate !== "function" || !valid(method, path, body))
        throw new Error("Invalid workspace update")
      mutation = { payload: jsonPayload(body), status: 200 }
    } else if (relative) {
      if (live !== true || typeof validate !== "function") throw new Error("Invalid agent request")
      mutation = relativeMutation(method, path, body)
    } else if (scope === "bot-delete" || remove) {
      if (
        !remove ||
        scope !== "bot-delete" ||
        live !== true ||
        body !== undefined ||
        typeof validate !== "function"
      )
        throw new Error("Invalid bot removal")
      mutation = { status: 204, payload: {} }
    } else if (path.startsWith("voice/calls")) {
      if (live !== true || validate) throw new Error("Invalid voice request")
      mutation = voiceMutation(method, path, body)
    } else if (
      (path.startsWith("plugins/") && path.endsWith("/token")) ||
      (path.startsWith("workspaces/") && path.includes("/panes/") && path.endsWith("/close"))
    ) {
      if (live !== true || validate) throw new Error("Invalid plugin request")
      mutation = pluginMutation(method, path, body)
    } else if (taskStop(path)) {
      if (live !== true || method !== "POST" || body !== undefined)
        throw new Error("Invalid task action")
      mutation = { status: 204, payload: {} }
    } else if (requiresSnapshot(path)) {
      if (live !== true) throw new Error("Read-only worktree")
      if (typeof validate !== "function") throw new Error("Queue check required")
      if (path.endsWith("/plan-approval")) mutation = planMutation(method, path, body)
      else if (path.endsWith("/fork")) mutation = forkMutation(method, path, body)
      else if (path.endsWith("/connect")) mutation = connectMutation(method, path, body)
      else if (path.endsWith("/mode")) mutation = modeMutation(method, path, body)
      else if (path.endsWith("/goal")) mutation = goalMutation(method, path, body)
      else if (path.endsWith("/config")) mutation = configMutation(method, path, body)
      else if (path.endsWith("/cancel")) mutation = cancelMutation(method, path, body)
      else mutation = queueMutation(method, path, body)
    }

    const prompt = method === "POST" && /^sessions\/[a-z0-9_-]+\/prompt$/i.test(path)
    const answer =
      method === "POST" && /^(sessions\/[a-z0-9_-]+)\/questions\/[^/?#]+\/answer$/i.exec(path)
    try {
      if (answer && !validate) throw new Error("Question check required")
      await checkMachine()
      if (validate) {
        if (!prompt && !answer && !mutation) throw new Error("Invalid chat action")
        const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(7000)])
        if (relative || scope === "feed" || scope === "remote-project" || sandbox) await validate()
        else if (renaming || attention) {
          if (validate(await current("navigation", signal)) !== true)
            throw new Error("Workspace changed")
        } else if (remove) {
          const [navigation, bots] = await Promise.all([
            current("navigation", signal),
            current("bots", signal)
          ])
          requireSyncCheck(validate({ navigation, bots }))
        } else if (answer && !["bot", "plan", "agent", "workspace-agent"].includes(scope))
          validate(await current(answer[1], signal))
        else {
          const session = answer?.[1] ?? mutation?.session ?? path.slice(0, -"/prompt".length)
          const get = (target) => current(target, signal)
          const { page, ...listing } = await readChat(session, get, scope)
          const result = validate(page, listing)
          if (mutation || answer || scope?.positions || scope === "agent") requireSyncCheck(result)
        }
        signal.throwIfAborted()
      }
    } catch (error) {
      if (prompt) throw new UnsentPrompt("Chat changed before sending", { cause: error })
      throw error
    }
    const request = {
      method,
      ...(mutation?.payload ?? jsonPayload(body)),
      signal: AbortSignal.any([stop.signal, AbortSignal.timeout(30000)]),
      redirect: "error"
    }
    const response = await send(path, request)
    const creating = path === "projects" || /^bots\/[a-z0-9_-]+\/fork$/i.test(path)
    let allowed = method === "POST" && creating ? [201] : [200, 201]
    if (sandbox) allowed = [201, 202]
    else if (mutation) allowed = [mutation.status]
    else if (
      method === "PATCH" ||
      /^bots\/[a-z0-9_-]+\/projects(?:\/[a-z0-9_-]+)?$/i.test(path) ||
      path === "sync/bot-sections" ||
      path === "sync/client-preferences" ||
      path === "sync/workspace-sections" ||
      path === "fs/move" ||
      path === "sessions/wait" ||
      path.endsWith("/archive") ||
      /^sessions\/[a-z0-9_-]+\/(?:read|unread)$/i.test(path)
    )
      allowed = [200]
    else if (answer || prompt || /^projects\/[a-z0-9_-]+\/worktree-setups$/i.test(path))
      allowed = [202]
    if ((prompt || mutation?.edit) && response.status === 422 && body.attachments?.length) {
      const result = await readJson(response, 64 * 1024)
      await checkMachine()
      stop.signal.throwIfAborted()
      const missing = body.attachments.find(
        ({ fileId }) => result?.error === "Unknown attachment file: " + fileId
      )
      if (missing) throw new MissingAttachment(missing.fileId)
      throw new Error("No worktree confirmation")
    }
    if (!allowed.includes(response.status)) {
      await response.body?.cancel()
      throw Object.assign(new Error("No worktree confirmation"), { status: response.status })
    }
    let data
    if (mutation?.status !== 204)
      data = await readJson(response, prompt || answer ? 64 * 1024 : 1024 * 1024)
    await checkMachine()
    stop.signal.throwIfAborted()
    return data
  }
}

function jsonPayload(body) {
  return { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
}

function requiresSnapshot(path) {
  const prefix =
    /^\/v1\/sessions\/[^/]*\/(?:queue|cancel|config|connect|goal|mode|fork|plan-approval)(?:[/\\?#]|$)/i
  const route = "/v1/" + path
  if (prefix.test(route)) return true
  const { pathname } = new URL(route, "http://127.0.0.1")
  return prefix.test(pathname.replace(/\/+/g, "/"))
}

function planMutation(method, path, body) {
  const session = /^(sessions\/[a-z0-9_-]{1,128})\/plan-approval$/i.exec(path)?.[1]
  if (!session || method !== "DELETE" || body !== undefined) throw new Error("Invalid plan action")
  return { session, status: 204, payload: {} }
}

function forkMutation(method, path, body) {
  const session = /^(sessions\/[a-z0-9_-]{1,128})\/fork$/i.exec(path)?.[1]
  if (!session || method !== "POST" || body !== undefined) throw new Error("Invalid fork request")
  return { session, status: 201, payload: {} }
}

function connectMutation(method, path, body) {
  const session = /^(sessions\/[a-z0-9_-]{1,128})\/connect$/i.exec(path)?.[1]
  if (!session || method !== "POST" || body !== undefined)
    throw new Error("Invalid connection request")
  return { session, status: 200, payload: {} }
}

function modeMutation(method, path, body) {
  const session = /^(sessions\/[a-z0-9_-]{1,128})\/mode$/i.exec(path)?.[1]
  if (
    !session ||
    method !== "POST" ||
    !actionId(body?.clientActionId) ||
    !validId(body.modeId) ||
    !Object.hasOwn(body, "clientActionId") ||
    !Object.hasOwn(body, "modeId") ||
    Object.keys(body).length !== 2
  )
    throw new Error("Invalid mode action")
  return {
    session,
    status: 202,
    payload: jsonPayload({ modeId: body.modeId, clientActionId: body.clientActionId })
  }
}

function goalMutation(method, path, body) {
  const session = /^(sessions\/[a-z0-9_-]{1,128})\/goal$/i.exec(path)?.[1]
  if (!session) throw new Error("Invalid goal path")
  if (method === "DELETE" && body === undefined) return { session, status: 204, payload: {} }
  if (
    method !== "POST" ||
    !actionId(body?.clientActionId) ||
    !Object.hasOwn(body, "clientActionId") ||
    Object.keys(body).length !== 2
  )
    throw new Error("Invalid goal action")
  const { clientActionId } = body
  if (Object.hasOwn(body, "status") && ["active", "paused"].includes(body.status))
    return { session, status: 202, payload: jsonPayload({ clientActionId, status: body.status }) }
  if (Object.hasOwn(body, "objective") && publicStep(body.objective))
    return {
      session,
      status: 202,
      payload: jsonPayload({ clientActionId, objective: body.objective })
    }
  throw new Error("Invalid goal fields")
}

function configMutation(method, path, body) {
  const session = /^(sessions\/[a-z0-9_-]{1,128})\/config$/.exec(path)?.[1]
  const id = body?.clientActionId
  if (
    !session ||
    method !== "POST" ||
    !actionId(id) ||
    !fieldId(body.configId) ||
    !parameterText(body.value)
  )
    throw new Error("Invalid config action")
  if (
    !Object.hasOwn(body, "configId") ||
    !Object.hasOwn(body, "value") ||
    !Object.hasOwn(body, "clientActionId") ||
    Object.keys(body).length !== 3
  )
    throw new Error("Invalid config fields")
  return {
    session,
    status: 202,
    payload: jsonPayload({ configId: body.configId, value: body.value, clientActionId: id })
  }
}

function actionId(id) {
  const action = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i
  return typeof id === "string" && action.test(id)
}

function cancelMutation(method, path, body) {
  const session = /^(sessions\/[a-z0-9_-]{1,128})\/cancel$/i.exec(path)?.[1]
  const id = body?.clientActionId
  if (!session || method !== "POST" || !actionId(id)) throw new Error("Invalid stop action")
  if (Object.keys(body).length !== 1 || !Object.hasOwn(body, "clientActionId"))
    throw new Error("Invalid stop action")
  return { session, status: 202, payload: jsonPayload({ clientActionId: id }) }
}

function queueMutation(method, path, body) {
  const route = /^sessions\/([^/]+)\/queue(?:\/([^/]+)(\/send-now)?)?$/
  const [, id, item, sendNow] = route.exec(path) ?? []
  if (!validId(id)) throw new Error("Invalid queue action")
  if (item !== undefined && !validId(item)) throw new Error("Invalid queue action")
  if (!validQueueAction(method, item, sendNow, body)) throw new Error("Invalid queue action")

  const status = method === "DELETE" ? 204 : 200
  const mutation = {
    session: "sessions/" + id,
    status,
    payload: {},
    edit: method === "PATCH" && !!item
  }
  if (body !== undefined) mutation.payload = jsonPayload(body)
  return mutation
}

function validQueueAction(method, item, sendNow, body) {
  if (sendNow) return method === "POST" && emptyAction(body)
  if (!item) return method === "PATCH" && validOrder(body)
  if (method === "DELETE") return body === undefined
  return method === "PATCH" && validEdit(body)
}

function emptyAction(body) {
  if (body === undefined) return true
  if (!body || typeof body !== "object" || Array.isArray(body)) return false
  return Object.keys(body).length === 0
}

function validEdit(body) {
  return (
    typeof body?.text === "string" &&
    (body.attachments === undefined || validAttachments(body.attachments))
  )
}

function validOrder(body) {
  return Array.isArray(body?.queueItemIds) && body.queueItemIds.every(validId)
}

function requireSyncCheck(result) {
  if (result === false) throw new Error("Queue check failed")
  if (typeof result?.then !== "function") return
  void Promise.resolve(result).catch(() => undefined)
  throw new Error("Queue check must be synchronous")
}

export function selectedFiles({ record, stop, checkMachine, live, connect }, maxBytes) {
  return new Selections({
    maxBytes,
    sizes: Boolean(connect),
    send: live ? fileUpload(record, stop, checkMachine) : undefined
  })
}

export function fileUpload(record, stop, checkMachine) {
  return async function upload({ name, sizeBytes, mimeType }, body) {
    stop.signal.throwIfAborted()
    await checkMachine()
    const path = "http://127.0.0.1:" + record.port + "/v1/files?name=" + encodeURIComponent(name)
    const response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": mimeType, "Content-Length": String(sizeBytes) },
      body,
      duplex: "half",
      signal: AbortSignal.any([stop.signal, AbortSignal.timeout(120000)]),
      redirect: "error"
    })
    if (response.status !== 201) {
      await response.body?.cancel()
      throw new Error("Upload declined")
    }
    const data = await readJson(response, 65536)
    await checkMachine()
    stop.signal.throwIfAborted()
    return data
  }
}
