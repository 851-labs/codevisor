import { hash, randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { publicSource } from "./conversation-visibility.mjs"
import { verifiedSession } from "./conversation.mjs"
import { chatMembership, consistentFork, directChat, finishedTask } from "./delivery-rules.mjs"
import { plainText } from "./question-fields.mjs"
import { hasHiddenTag } from "./quote-tags.mjs"
import { timestamp, validId } from "./records.mjs"
import { publicStep } from "./working-plan.mjs"
import { projectNavigation } from "./workspaces.mjs"

const maxRows = 64
const maxSourceRows = 512
const maxOutputBytes = 16 * 1024
const maxOutputLines = 50
const maxField = 16 * 1024

export function inspectorTasks({
  info,
  routes,
  get,
  post,
  verifyTab,
  project = projectNavigation
}) {
  const offers = new WeakMap()
  const stopping = new Set()
  const live = typeof post === "function"

  function current(owner, batch) {
    return (
      routes.get(owner.id) === owner &&
      offers.get(owner) === batch &&
      isDeepStrictEqual(batch.route, owner)
    )
  }

  async function checkedChat(owner, batch, listing) {
    const route = batch.route
    const navigation = listing ?? (await get("navigation"))
    const fresh = project(info, navigation).routes
    verifyTab(route, fresh.get(route.id))
    if (!current(owner, batch) || !visible(navigation)) return undefined

    const member = membership(route, navigation)
    if (!member) return undefined
    const page = await get("sessions/" + route.id)
    const session = inspectedSession(route, navigation, page, member)
    if (!current(owner, batch) || !session) return undefined

    return { info, live, route, navigation, fresh, routes, session, page }
  }

  async function read(owner, batch, kind, listing) {
    const context = await checkedChat(owner, batch, listing)
    if (!context || !current(owner, batch)) return []
    if (kind === "session") return sessionTasks(context)

    const path = "workspaces/" + context.route.workspaceId + "/exec-tasks"
    let remote
    try {
      remote = await get(path)
    } catch {
      remote = undefined
    }
    const commands = execTasks(context, remote, path)
    if (kind === "exec") return commands
    return [...sessionTasks(context), ...commands]
  }

  async function list(route, listing) {
    const owner = routes.get(route)
    if (!validId(route) || owner?.id !== route || !validId(owner.workspaceId)) return []
    const previous = offers.get(owner)
    const batch = { route: { ...owner }, entries: new Map(), blocked: new Set(stopping) }
    offers.set(owner, batch)
    try {
      const tasks = await read(owner, batch, undefined, listing)
      if (!current(owner, batch)) return []
      const rows = []
      for (const task of tasks) {
        if (batch.blocked.has(task.path)) continue
        const prior = previous?.entries.get(task.path)
        const id = matches(prior, task) ? prior.id : randomUUID()
        batch.entries.set(task.path, { ...task, id })
        rows.push({ id, ...task.row })
      }
      return rows
    } catch {
      return []
    } finally {
      batch.blocked = undefined
    }
  }

  function consume(path) {
    stopping.add(path)
    for (const owner of routes.values()) {
      const batch = offers.get(owner)
      batch?.entries.delete(path)
      batch?.blocked?.add(path)
    }
  }

  async function action(request) {
    if (!explicitAction(request)) return { ok: false }
    const { route, id, action: operation } = request
    const owner = routes.get(route)
    const batch = offers.get(owner)
    const entry = batch && [...batch.entries.values()].find((item) => item.id === id)
    if (!entry || !allowed(entry.row, operation) || !current(owner, batch)) return { ok: false }

    const { path, row } = entry
    const stop = operation === "stop"
    if (stop) consume(path)
    try {
      const tasks = await read(owner, batch, row.kind)
      const fresh = tasks.find((task) => task.path === path)
      if (!current(owner, batch) || !matches(entry, fresh)) {
        batch.entries.delete(path)
        return { ok: false }
      }
      if (stop) {
        const result = await post(path + "/stop", undefined)
        return { ok: result === undefined }
      }
      if (!batch.entries.has(path)) return { ok: false }
      entry.cursor = fresh.cursor
      entry.navigation = fresh.navigation
      const response = await get(path + "/output")
      if (!current(owner, batch) || !batch.entries.has(path)) return { ok: false }
      return output(response, row.status)
    } catch {
      return { ok: false }
    } finally {
      if (stop) stopping.delete(path)
    }
  }

  return { list, action }
}

function explicitAction(request) {
  if (!request || Object.getPrototypeOf(request) !== Object.prototype) return false
  if (Reflect.ownKeys(request).length !== 3) return false
  return ["route", "id", "action"].every((key) => {
    const field = Object.getOwnPropertyDescriptor(request, key)
    return field?.enumerable && typeof field.value === "string"
  })
}

function matches(entry, fresh) {
  return (
    entry &&
    fresh &&
    entry.key === fresh.key &&
    fresh.cursor >= entry.cursor &&
    fresh.navigation >= entry.navigation
  )
}

function allowed(row, action) {
  if (action === "stop") return row.can_stop
  return action === "output" && row.has_output
}

function exact(value, fields) {
  return publicSource(value) && Object.keys(value).every((key) => fields.includes(key))
}

const restricted =
  /^(?:backgroundTasks?)?(?:is)?(?:secret|sensitive|confidential|redacted|private|hidden|internal|nested|incomplete|clipped|partial|truncated)$/i

function visible(value) {
  if (!publicSource(value)) return false
  for (const source of [value, value.meta, value._meta, value.metadata]) {
    if (source == null) continue
    if (Object.keys(source).some((key) => restricted.test(key) && source[key] !== false))
      return false
    if (source.parentToolUseId != null || source.parent_tool_use_id != null) return false
    if (
      source !== value &&
      Object.values(source).some((field) => field && typeof field === "object")
    )
      return false
  }
  return true
}

function visibleChat(route, checkout, chat) {
  if (!directChat(route, checkout, chat) || chat.latestBotMessage != null) return false
  const { origin, ...fields } = chat
  return origin === "codevisor" && visible(fields)
}

function membership(route, navigation) {
  const member = chatMembership(route, navigation)
  if (!member || !visibleChat(route, member.checkout, member.summary)) return undefined
  const workspace = navigation.workspaces.find((row) => row.id === route.workspaceId)
  const { origin: _origin, ...project } = member.project
  if (![member.pane, member.checkout, workspace, project].every(visible)) return undefined
  return member
}

const cursor = (value) => Number.isSafeInteger(value) && value >= 0

export function inspectedSession(route, navigation, page, member = membership(route, navigation)) {
  if (!member || !visible(navigation)) return undefined
  const session = verifiedSession(route, page)
  return currentPage(page, member, route, navigation) ? session : undefined
}

function currentPage(page, { checkout, summary }, route, navigation) {
  const { session } = page
  if (!visible(page) || page.hasNewer !== false) return false
  if (!cursor(page.eventCursor) || !cursor(navigation.eventCursor)) return false
  if (!visibleChat(route, checkout, session) || !consistentFork(summary, session)) return false
  const fields = ["agentSessionId", "harnessId", "harnessAccountId", "createdBy"]
  if (fields.some((key) => summary[key] !== session[key])) return false
  if (session.agentSessionId === undefined || session.agentSessionId === "") return true
  return (
    validId(session.agentSessionId) &&
    !navigation.sessions.some(
      (other) =>
        other !== summary &&
        other?.serverId === route.serverId &&
        other.agentSessionId === session.agentSessionId
    )
  )
}

function uniqueTasks(items, key) {
  if (!Array.isArray(items) || items.length > maxSourceRows) return []
  const tasks = new Map()
  for (const row of items) {
    const id = row?.[key]
    if (typeof id !== "string" || !/^[a-z0-9_-][a-z0-9_.:-]{0,127}$/i.test(id)) continue
    tasks.set(id, tasks.has(id) ? undefined : row)
  }
  return [...tasks.values()].filter(Boolean)
}

const sessionFields = [
  "id",
  "description",
  "status",
  "taskType",
  "toolUseId",
  "startedAt",
  "command",
  "canStop",
  "hasOutput"
]
const execFields = [
  "taskId",
  "sessionId",
  "machine",
  "description",
  "command",
  "startedAt",
  "outputPath"
]
const active = new Set(["running", "pending", "paused"])

function statusOf(value) {
  if (typeof value !== "string" || value.length > 32) return "unknown"
  const status = value.trim().toLowerCase()
  if (status === "canceled") return "cancelled"
  if (active.has(status) || finishedTask({ status })) return status
  return "unknown"
}

function sessionTasks(context) {
  const { page, route, live, session } = context
  const tasks = []
  for (const task of uniqueTasks(page.backgroundTasks, "id")) {
    if (!exact(task, sessionFields) || !validTask(task)) continue
    if (task.toolUseId !== undefined && !validId(task.toolUseId)) continue
    if (!validId(task.taskType) || !bounded(task.status)) continue
    if (!optionalFlag(task.canStop) || !optionalFlag(task.hasOutput)) continue
    const status = statusOf(task.status)
    const row = {
      ...presentation(task, taskTitle(task.taskType)),
      kind: "session",
      status,
      can_stop: live && !!session.agentSessionId && task.canStop === true && active.has(status),
      has_output: task.hasOutput === true,
      machine: "",
      tool_id: task.toolUseId ?? ""
    }
    const path = "sessions/" + route.id + "/tasks/" + encodeURIComponent(task.id)
    tasks.push(observation(context, path, task, row))
    if (tasks.length === maxRows) break
  }
  return tasks
}

function execOwner(context, id) {
  const { routes, fresh, navigation, route } = context
  if (id === route.id) return route
  const owner = routes.get(id)
  if (!owner || owner.workspaceId !== route.workspaceId) return undefined
  if (!isDeepStrictEqual(owner, fresh.get(id)) || !membership(owner, navigation)) return undefined
  return owner
}

function execTasks(context, remote, path) {
  if (!exact(remote, ["items"])) return []
  const tasks = []
  for (const task of uniqueTasks(remote.items, "taskId")) {
    if (!exact(task, execFields) || !validTask(task) || !timestamp(task.startedAt)) continue
    if (!validId(task.sessionId) || !exact(task.machine, ["machineId", "name"])) continue
    const { machineId, name } = task.machine
    if (!validId(machineId) || !bounded(name) || !bounded(task.command)) continue
    if (task.outputPath !== undefined && !bounded(task.outputPath)) continue
    const owner = execOwner(context, task.sessionId)
    if (!owner) continue

    const local = [context.info.id, context.info.machineId].includes(machineId)
    const row = {
      ...presentation(task, "Background command"),
      kind: "exec",
      status: "running",
      can_stop: context.live,
      has_output: true,
      machine: local ? "" : label(name, "Remote machine"),
      tool_id: ""
    }
    tasks.push(observation(context, path + "/" + encodeURIComponent(task.taskId), task, row, owner))
    if (tasks.length === maxRows) break
  }
  return tasks
}

function observation({ route, session, page, navigation }, path, task, row, owner) {
  const fields = row.kind === "session" ? sessionFields : execFields
  const values = fields.map((key) => {
    if (key === "machine") return [task.machine.machineId, task.machine.name]
    return task[key]
  })
  const identity = [
    route,
    owner,
    session.agentSessionId,
    session.harnessId,
    session.harnessAccountId,
    session.forkedFromAgentId,
    values
  ]
  const key = hash("sha256", JSON.stringify(identity))
  return { path, key, row, cursor: page.eventCursor, navigation: navigation.eventCursor }
}

function bounded(value) {
  return typeof value === "string" && value.length <= maxField && value.isWellFormed()
}

function optionalFlag(value) {
  return value === undefined || typeof value === "boolean"
}

function validTask(task) {
  return (
    bounded(task.description) &&
    (task.command === undefined || bounded(task.command)) &&
    (task.startedAt === undefined || timestamp(task.startedAt))
  )
}

function taskTitle(type) {
  if (["shell", "local_bash"].includes(type)) return "Background command"
  if (["monitor", "monitor_mcp"].includes(type)) return "Monitor"
  if (["subagent", "local_agent", "remote_agent", "in_process_teammate"].includes(type))
    return "Subagent"
  if (["workflow", "local_workflow"].includes(type)) return "Workflow"
  return "Background task"
}

function label(text, fallback) {
  if (!plainText(text, 160) || !publicStep(text)) return fallback
  if (/[/\\]|(?:^|\s)-\S/.test(text.normalize("NFKC"))) return fallback
  return text
}

const executables = new Set([
  "bash",
  "bun",
  "cargo",
  "curl",
  "deno",
  "docker",
  "git",
  "go",
  "make",
  "node",
  "npm",
  "pnpm",
  "python",
  "python3",
  "ruby",
  "sh",
  "swift",
  "xcodebuild",
  "yarn",
  "zsh"
])

function commandLabel(description, command, fallback) {
  const title = label(description, fallback)
  if (!command || title === fallback) return title
  if (command.includes(title) || title.includes(command.trim())) return fallback
  const argumentsPattern = /(?:^|\s)(?:--?[\w-]+[=\s]+|\w+=)["']?([^\s"']+)/g
  for (const [, value] of command.matchAll(argumentsPattern)) {
    if (title.includes(value)) return fallback
  }
  return title
}

function presentation({ description, command, startedAt }, fallback) {
  const program = command?.trim().split(/\s/, 1)[0]
  const title = commandLabel(description, command, fallback)
  return {
    title,
    description: title,
    started_ms: startedAt ? Date.parse(startedAt) : 0,
    command: executables.has(program) ? program : ""
  }
}

function output(response, status) {
  if (!exact(response, ["lines"]) || !Array.isArray(response.lines)) return { ok: false }
  const { lines } = response
  if (lines.length > maxSourceRows || !lines.every(safeLine)) return { ok: false }
  const text = lines.slice(-maxOutputLines).join("\n")
  if (hasHiddenTag(text)) return { ok: false }
  const bytes = Buffer.from(text)
  let start = Math.max(0, bytes.length - maxOutputBytes)
  while ((bytes[start] & 0xc0) === 0x80) start++
  const truncated = lines.length > maxOutputLines || start > 0
  return { ok: true, output: bytes.toString("utf8", start), status, truncated }
}

function safeLine(line) {
  return (
    typeof line === "string" &&
    line.isWellFormed() &&
    !hasHiddenTag(line) &&
    !/(?!\r\n|[\n\t])[\p{Cc}\p{Bidi_Control}]/u.test(line)
  )
}
