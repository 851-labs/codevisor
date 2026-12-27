import { lstatSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { conversation } from "./conversation.mjs"
import { discoverModels } from "./discovery.mjs"
import { documentRoute, documentTab, documentRequest, documentReply } from "./documents.mjs"
import { chatCheckout, Inspector } from "./inspector.mjs"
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

function paneSummary(pane, server) {
  if (
    pane.providerId !== "codevisor" ||
    (pane.resourceServerId != null && pane.resourceServerId !== server)
  )
    return undefined
  const kind = pane.paneType
  const id = kind + ":" + pane.id
  let metadata
  try {
    metadata = JSON.parse(pane.metadata ?? "{}")
  } catch {
    if (kind === "terminal") return undefined
  }
  if (kind === "terminal") {
    if (metadata?.attachOnly || (pane.resourceKind != null && pane.resourceKind !== "terminal"))
      return undefined
    const title = display(pane.title) || display(pane.liveTitle) || "Terminal"
    const states = ["working", "done", "blocked", "error", "idle"]
    const detail = states.includes(pane.terminalActivity) ? pane.terminalActivity : ""
    return { id, kind, title, detail }
  }
  if (pane.resourceKind != null || pane.resourceId != null) return undefined
  const title = display(pane.title) || "Browser"
  const url = typeof metadata?.url === "string" ? URL.parse(metadata.url) : null
  const detail =
    url && ["https:", "http:"].includes(url.protocol) && !url.username && !url.password
      ? url.origin
      : ""
  const tab = { id, kind, title, detail }
  if (typeof metadata?.favicon === "string" && /^[0-9a-f]{64}$/.test(metadata.favicon))
    tab.favicon = metadata.favicon
  return tab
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
        if (pane.workspaceId !== w.id) continue
        if (tabs.length >= 64 && (pane.paneType !== "chat" || pane.resourceId !== w.mainSessionId))
          continue
        if (pane.paneType === "browser" || pane.paneType === "terminal") {
          const tab = paneSummary(pane, info.id)
          if (tab) tabs.push(tab)
          continue
        }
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
          pane: pane.id,
          ...chatCheckout(pane, session, w, checkouts)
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

async function read(port, route, limit = 16 * 1024 * 1024, signal = AbortSignal.timeout(5000)) {
  const response = await fetch("http://127.0.0.1:" + port + "/v1/" + route, {
    redirect: "error",
    signal
  })
  if (!response.ok) throw new Error("Worktree request failed")
  const chunks = []
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.byteLength
    if (bytes > limit) throw new Error("Worktree response too large")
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
  const [navigation, sections] = await Promise.all([
    read(record.port, "navigation"),
    read(record.port, "sync/workspace-sections").catch(() => null)
  ])
  const after = await verify(record)
  if (before.id !== after.id || before.machineId !== after.machineId)
    throw new Error("Machine changed while loading workspaces")
  const { routes, ...view } = projectNavigation(after, navigation)
  view.workspaces = groupedWorkspaces(view.workspaces, sections)
  const inspector = new Inspector(view.workspaces, routes)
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
  const stop = new AbortController()
  const models = discoverModels(async () => {
    await checkMachine()
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(45000)])
    const capabilities = await read(record.port, "capabilities", 16 * 1024 * 1024, signal)
    await checkMachine()
    return projectCatalog(capabilities)
  })
  async function open(id) {
    if (id === "@models") {
      const reply = models()
      if (!reply.waiting && reply.ok) await checkMachine()
      return reply
    }
    if (/^(?:tree|preview|media|links):/.test(id)) {
      await checkMachine()
      const fresh = projectNavigation(after, await read(record.port, "navigation"))
      const route = inspector.request(id, fresh.routes)
      const result = await read(record.port, route)
      await checkMachine()
      return inspector.reply(id, result)
    }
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
  async function favicon(reference) {
    if (!/^[0-9a-f]{64}$/.test(reference)) throw new Error("Invalid favicon reference")
    return read(record.port, "browser/state/favicons/" + reference, 192 * 1024)
  }
  return { snapshot: view, open, favicon, close: () => stop.abort() }
}
