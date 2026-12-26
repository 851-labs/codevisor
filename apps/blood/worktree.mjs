import { lstatSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { conversation } from "./conversation.mjs"
import { documentRoute, documentTab, documentRequest, documentReply } from "./documents.mjs"
import { groupedWorkspaces } from "./sections.mjs"

function validId(value) {
  return typeof value === "string" && /^[a-z0-9_-]{1,128}$/i.test(value)
}

function validAddress(record) {
  return (
    Number.isInteger(record.port) &&
    record.port >= 1 &&
    record.port <= 65535 &&
    Number.isSafeInteger(record.pid) &&
    record.pid > 0 &&
    record.pid <= 2147483647 &&
    validId(record.bootId)
  )
}

export function acceptsBoot(record, health, info) {
  return (
    validAddress(record) &&
    health.ok === true &&
    health.serviceManaged !== true &&
    health.database === "ready" &&
    health.bootId === record.bootId &&
    health.processId === record.pid &&
    info.kind === "local" &&
    validId(info.id) &&
    validId(info.machineId) &&
    Boolean(info.version) &&
    health.version === info.version
  )
}

export function worktreeRecord(repo) {
  let folder = repo
  for (const part of ["tmp", ".codevisor", "data"]) {
    folder = join(folder, part)
    if (!lstatSync(folder).isDirectory()) throw new Error("Invalid worktree data directory")
  }
  function record(name) {
    const path = join(folder, name)
    const meta = lstatSync(path)
    if (!meta.isFile() || meta.size > 16384) throw new Error("Invalid worktree startup file")
    return JSON.parse(readFileSync(path, "utf8"))
  }
  const port = record("server-port.json")
  const startup = record("server-startup.json")
  if (!validAddress(port) || port.pid !== startup.pid || port.bootId !== startup.bootId)
    throw new Error("Start this checkout with bun run dev first")
  return port
}

function unique(rows) {
  const byId = new Map()
  for (const row of rows) {
    if (!validId(row?.id)) continue
    const id = row.id.toLowerCase()
    byId.set(id, byId.has(id) ? undefined : row)
  }
  return [...byId.values()].filter(Boolean)
}

function display(text) {
  if (typeof text !== "string") return ""
  return text
    .replace(/\p{Cc}/gu, " ")
    .trim()
    .slice(0, 256)
    .toWellFormed()
}

function choices(field) {
  const items = new Map()
  for (const option of field?.options ?? []) {
    const id = option.value
    if (typeof id !== "string" || !id || id.length > 256 || items.has(id)) continue
    items.set(id, { id, name: display(option.name) || display(id) })
    if (items.size === 512) break
  }
  return [...items.values()]
}

export function projectCatalog(capabilities) {
  const result = []
  for (const { harness, configOptions } of capabilities.harnesses ?? []) {
    if (harness?.readiness?.state !== "ready" || !validId(harness.id)) continue
    const models = choices(configOptions?.find((field) => field.category === "model"))
    if (!models.length) continue
    const level = configOptions.find((field) => field.category === "thought_level")
    result.push({
      id: harness.id,
      name: display(harness.name) || harness.id,
      models,
      efforts: choices(level),
      effort: display(level?.currentValue)
    })
  }
  return unique(result)
}

export function projectNavigation(info, navigation) {
  const sessions = new Map(
    unique(navigation.sessions ?? []).map((session) => [session.id, session])
  )
  const panes = unique(navigation.panes ?? []).toSorted((a, b) => {
    if (a.position === b.position) return a.id.localeCompare(b.id)
    return (a.position ?? "\uffff") < (b.position ?? "\uffff") ? -1 : 1
  })
  const checkouts = unique(navigation.checkouts ?? [])
  const routes = new Map()
  const projects = new Map()
  for (const project of unique(navigation.projects)) {
    if (project.isBot || !display(project.name)) continue
    projects.set(project.id, {
      id: project.id,
      name: display(project.name),
      scratch: project.isScratch
    })
  }
  const workspaces = unique(navigation.workspaces)
    .filter((w) => w.serverId === info.id && w.isArchived === false && projects.has(w.projectId))
    .toSorted((a, b) => {
      const x = a.sidebarPosition ?? "\uffff"
      const y = b.sidebarPosition ?? "\uffff"
      if (x === y) return a.id.localeCompare(b.id)
      return x < y ? -1 : 1
    })
    .slice(0, 128)
    .map((w) => {
      const tabs = []
      let home = null
      for (const pane of panes) {
        if (pane.workspaceId !== w.id || (pane.resourceId !== w.mainSessionId && tabs.length >= 64))
          continue
        if (pane.paneType === "file") {
          const route = documentRoute(pane, w, checkouts)
          if (route) {
            tabs.push(documentTab(route))
            routes.set(route.id, route)
          }
          continue
        }
        if (
          pane.paneType !== "chat" ||
          pane.providerId !== "codevisor" ||
          pane.resourceKind !== "session" ||
          (pane.resourceServerId != null && pane.resourceServerId !== info.id)
        )
          continue
        const session = sessions.get(pane.resourceId)
        if (
          !session ||
          session.serverId !== info.id ||
          session.projectId !== w.projectId ||
          session.workspaceId !== w.id ||
          session.isArchived ||
          session.archivedAt ||
          !session.createdAt ||
          !w.createdAt ||
          routes.has(session.id)
        )
          continue
        const { id, createdAt } = session
        routes.set(id, {
          id,
          createdAt,
          serverId: info.id,
          workspaceId: w.id,
          projectId: w.projectId,
          workspaceCreated: w.createdAt,
          pane: pane.id
        })
        const chat = {
          id,
          title: display(session.title) || "Chat",
          harness: validId(session.harnessId) ? session.harnessId : ""
        }
        if (id === w.mainSessionId) home = chat
        else tabs.push(chat)
      }
      return {
        name: display(w.name) || "Workspace",
        id: w.id,
        project: projects.get(w.projectId).name,
        handle: display(w.handle),
        tabs,
        home
      }
    })
  return {
    routes,
    machine: display(info.name),
    symbol:
      typeof info.icon === "string" && /^[a-z0-9.]{1,48}$/.test(info.icon)
        ? info.icon
        : "desktopcomputer",
    projects: [...projects.values()]
      .filter((p) => !p.scratch)
      .slice(0, 128)
      .map(({ id, name }) => ({ id, name })),
    workspaces
  }
}

async function read(port, route) {
  const response = await fetch("http://127.0.0.1:" + port + "/v1/" + route, {
    redirect: "error",
    signal: AbortSignal.timeout(route === "capabilities" ? 15000 : 5000)
  })
  if (!response.ok) throw new Error("Worktree request failed")
  const chunks = []
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.byteLength
    if (bytes > 16 * 1024 * 1024) throw new Error("Worktree response too large")
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"))
}

async function verify(record) {
  process.kill(record.pid, 0)
  const health = await read(record.port, "health")
  const info = await read(record.port, "info")
  if (!acceptsBoot(record, health, info)) throw new Error("The local server identity has changed")
  return info
}

export function verifyTab(expected, fresh) {
  if (!fresh || Object.keys(expected).some((key) => fresh[key] !== expected[key]))
    throw new Error("Workspace tab no longer available")
}

export async function worktree(repo) {
  const record = worktreeRecord(repo)
  const before = await verify(record)
  const [navigation, sections, capabilities] = await Promise.all([
    read(record.port, "navigation"),
    read(record.port, "sync/workspace-sections").catch(() => null),
    read(record.port, "capabilities").catch(() => {
      console.warn("Model catalog unavailable")
      return null
    })
  ])
  const after = await verify(record)
  if (before.id !== after.id || before.machineId !== after.machineId)
    throw new Error("Machine changed while loading workspaces")
  const { routes, ...view } = projectNavigation(after, navigation)
  view.workspaces = groupedWorkspaces(view.workspaces, sections)
  async function checkMachine() {
    const observed = worktreeRecord(repo)
    if (
      record.pid !== observed.pid ||
      record.port !== observed.port ||
      record.bootId !== observed.bootId
    )
      throw new Error("Worktree server changed")
    const current = await verify(record)
    if (current.id !== after.id || current.machineId !== after.machineId)
      throw new Error("Worktree machine changed")
  }
  async function open(id) {
    const expected = routes.get(id)
    if (!expected) throw new Error("Unknown workspace tab")
    await checkMachine()
    const fresh = projectNavigation(after, await read(record.port, "navigation")).routes.get(id)
    verifyTab(expected, fresh)
    if (expected.path) {
      const file = await read(record.port, documentRequest(expected))
      await checkMachine()
      return documentReply(expected, file)
    }
    const page = await read(record.port, "sessions/" + id)
    await checkMachine()
    return conversation(expected, page)
  }
  return { snapshot: { ...view, catalog: projectCatalog(capabilities ?? {}) }, open }
}
