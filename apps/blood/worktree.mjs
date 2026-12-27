import { activityTarget, readActivity } from "./activity.mjs"
import { conversation } from "./conversation.mjs"
import { following } from "./delivery.mjs"
import { discoverModels } from "./discovery.mjs"
import { documentRoute, documentTab, documentRequest } from "./documents.mjs"
import { harnessPanel } from "./harness-panel.mjs"
import { chatCheckout, Inspector } from "./inspector.mjs"
import { frameCapabilities } from "./launch-config.mjs"
import { chatPictures } from "./picture-sources.mjs"
import { acceptsBoot, validId, worktreeRecord } from "./records.mjs"
import { groupedWorkspaces } from "./sections.mjs"
import { Selections } from "./staging.mjs"

function unique(rows, key = "id") {
  const byId = new Map()
  for (const row of rows) {
    const value = row?.[key]
    if (!validId(value)) continue
    const id = value.toLowerCase()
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
  const listedPanes = navigation.panes ?? []
  const sessionLinks = listedPanes.filter((pane) => pane?.resourceKind === "session")
  const sessionPanes = new Set(unique(sessionLinks, "resourceId"))
  const panes = unique(listedPanes).toSorted((a, b) => {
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
          !sessionPanes.has(pane) ||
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
        else {
          home ??= chat
          tabs.push(chat)
        }
      }
      return {
        name: display(w.name) || "Workspace",
        id: w.id,
        project: projects.get(w.projectId).name,
        handle: display(w.handle),
        tabs: tabs.filter((tab) => tab !== home),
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
  return readJson(response, limit)
}

async function readJson(response, limit) {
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

function sandboxId(id) {
  return typeof id === "string" && /^[a-z0-9._-]+$/i.test(id) && id !== "." && id !== ".."
}

export function hasSandboxChoices(listing) {
  if (!Array.isArray(listing?.profiles) || !listing.profiles.length) return false
  const seen = new Set()
  return listing.profiles.every((profile) => {
    if (
      !sandboxId(profile?.id) ||
      !sandboxId(profile.provider) ||
      typeof profile.name !== "string" ||
      !profile.name.trim() ||
      /\p{Cc}/u.test(profile.name)
    )
      return false
    const id = profile.id.toLowerCase()
    if (seen.has(id)) return false
    seen.add(id)
    return true
  })
}

export async function worktree(repo, { live = false, manageHarnesses = false, frame } = {}) {
  if (frame && (live || manageHarnesses)) throw new Error("Frames require a read-only worktree")
  const record = worktreeRecord(repo)
  const before = await verify(record)
  const [navigation, sections, profiles] = await Promise.all([
    read(record.port, "navigation"),
    read(record.port, "sync/workspace-sections").catch(() => null),
    read(record.port, "sandbox-profiles", 1024 * 1024)
      .then(hasSandboxChoices)
      .catch(() => false)
  ])
  const after = await verify(record)
  if (before.id !== after.id || before.machineId !== after.machineId)
    throw new Error("Machine changed while loading workspaces")
  const { routes, ...view } = projectNavigation(after, navigation)
  view.has_sandbox_choices = profiles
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
  const files = new Selections({
    maxBytes: after.maxUploadBytes,
    send: live ? upload : undefined
  })
  async function upload({ name, sizeBytes, mimeType }, body) {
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
  async function checkedRead(path) {
    stop.signal.throwIfAborted()
    await checkMachine()
    const ms = path.startsWith("capabilities") ? 45000 : 7000
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(ms)])
    const data = await read(record.port, path, 16 * 1024 * 1024, signal)
    await checkMachine()
    stop.signal.throwIfAborted()
    return data
  }
  let catalog
  let actions
  if (live) {
    const { liveActions } = await import("./live.mjs")
    actions = liveActions({
      info: after,
      files,
      navigation,
      view,
      routes,
      inspector,
      sections,
      projectNavigation,
      verifyTab,
      catalog: () => catalog,
      get: checkedRead,
      async post(path, body) {
        stop.signal.throwIfAborted()
        await checkMachine()
        const response = await fetch("http://127.0.0.1:" + record.port + "/v1/" + path, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.any([stop.signal, AbortSignal.timeout(30000)]),
          redirect: "error"
        })
        const prompt = path.startsWith("sessions/")
        if (prompt ? response.status !== 202 : ![200, 201].includes(response.status))
          throw new Error("No worktree confirmation")
        const data = await readJson(response, prompt ? 64 * 1024 : 1024 * 1024)
        await checkMachine()
        stop.signal.throwIfAborted()
        return data
      }
    })
  }
  const delivery = actions?.delivery
  const models = frame
    ? undefined
    : discoverModels(async () => projectCatalog(await checkedRead("capabilities")))
  function refresh() {
    catalog = undefined
    models?.refresh()
  }
  async function saveHarness(path, body) {
    if (!manageHarnesses || path !== "sync/harnesses") throw new Error("Read-only worktree")
    const response = await fetch("http://127.0.0.1:" + record.port + "/v1/sync/harnesses", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.any([stop.signal, AbortSignal.timeout(7000)]),
      redirect: "error"
    })
    if (response.status !== 200) throw new Error("Could not confirm the change")
    return readJson(response, 2 * 1024 * 1024)
  }
  const harnesses = harnessPanel({
    serverId: after.id,
    verify: checkMachine,
    get: (path) =>
      read(
        record.port,
        path,
        2 * 1024 * 1024,
        AbortSignal.any([stop.signal, AbortSignal.timeout(7000)])
      ),
    put: manageHarnesses ? saveHarness : undefined,
    refresh
  })
  view.has_harnesses = true
  const pictures = chatPictures(record.port, stop.signal, checkMachine, async (expected) => {
    const fresh = projectNavigation(after, await read(record.port, "navigation"))
    verifyTab(expected, fresh.routes.get(expected.id))
    return read(record.port, "sessions/" + expected.id)
  })
  async function open(id) {
    if (id === "@harnesses" || id === "@harness-refresh") return harnesses.list(id)
    if (id === "@models" && frame) {
      const result = await frameCapabilities(checkedRead, frame)
      return { route: id, ok: true, catalog: projectCatalog(result) }
    }
    if (id === "@models") {
      const reply = models()
      if (!reply.waiting && reply.ok) {
        await checkMachine()
        catalog = reply.catalog
      }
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
    const detail = id.startsWith("work:") ? id : null
    if (detail) id = activityTarget(detail).chat
    const expected = routes.get(id)
    if (!expected) throw new Error("Unknown workspace tab")
    await checkMachine()
    const listing = await read(record.port, "navigation")
    const fresh = projectNavigation(after, listing).routes.get(id)
    verifyTab(expected, fresh)
    if (expected.path) {
      const file = await read(record.port, documentRequest(expected))
      await checkMachine()
      documentRequest(expected)
      return inspector.document(expected, file)
    }
    const page = await read(record.port, "sessions/" + id)
    await checkMachine()
    const reply = conversation(expected, page)
    if (detail) {
      const result = await readActivity(detail, reply, (path) =>
        read(record.port, path, 4 * 1024 * 1024)
      )
      await checkMachine()
      return result
    }
    if (delivery) {
      reply.confirmed = await delivery.reconcile(expected, page, async (cursor) => {
        const older = await read(
          record.port,
          "sessions/" + id + "/transcript?limit=64&before=" + cursor
        )
        await checkMachine()
        return older
      })
      reply.edited = delivery.edited(expected)
      reply.ticket = delivery.offer(expected, listing, page)
      reply.following = following(page)
      reply.cursor =
        Number.isSafeInteger(page.eventCursor) && page.eventCursor > 0 ? page.eventCursor : 0
    }
    pictures.offer(expected, page, reply)
    return { ...reply, links: inspector.links(expected, reply.lines) }
  }
  async function favicon(reference) {
    if (!/^[0-9a-f]{64}$/.test(reference)) throw new Error("Invalid favicon reference")
    return read(record.port, "browser/state/favicons/" + reference, 192 * 1024)
  }
  return {
    snapshot: view,
    files,
    verify: checkMachine,
    picture: pictures.load,
    original: pictures.original,
    open,
    favicon,
    submit: delivery?.submit.bind(delivery),
    start: actions?.start,
    toggle: manageHarnesses ? harnesses.change : undefined,
    async close() {
      stop.abort()
      await files.close()
    }
  }
}
