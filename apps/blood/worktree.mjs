import { activityTarget, readActivity } from "./activity.mjs"
import { archiveViews, readArchive } from "./archives.mjs"
import { botDirectory } from "./bots.mjs"
import { conversation } from "./conversation.mjs"
import { following } from "./delivery.mjs"
import { discoverModels } from "./discovery.mjs"
import { documentRequest } from "./documents.mjs"
import { frameFolder } from "./frame-locations.mjs"
import { harnessPanel } from "./harness-panel.mjs"
import { readDetails } from "./info-panel.mjs"
import { Inspector } from "./inspector.mjs"
import { frameCapabilities } from "./launch-config.mjs"
import { chatPictures } from "./picture-sources.mjs"
import { pinPanel } from "./pin-panel.mjs"
import { localProjects } from "./project-choices.mjs"
import { projectStars } from "./project-stars.mjs"
import { acceptsBoot, validId, worktreeRecord } from "./records.mjs"
import { workspaceRename } from "./rename-workspace.mjs"
import { groupedWorkspaces } from "./sections.mjs"
import { watchSidebar } from "./sidebar.mjs"
import { Selections } from "./staging.mjs"
import { projectUpdates } from "./updates.mjs"
import { workspacePins } from "./workspace-pins.mjs"
import { display, projectNavigation, unique } from "./workspaces.mjs"

export { projectNavigation }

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

async function read(port, route, limit = 16 * 1024 * 1024, signal = AbortSignal.timeout(5000)) {
  const response = await fetch("http://127.0.0.1:" + port + "/v1/" + route, {
    redirect: "error",
    signal
  })
  const setup = /^projects\/[a-z0-9_-]+\/worktree-setups\/[a-z0-9_-]+$/i.test(route)
  if (!response.ok || (setup && response.status !== 200)) {
    await response.body?.cancel()
    const error = new Error("Worktree request failed")
    if (setup) error.status = response.status
    throw error
  }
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

async function updateReport(port, signal) {
  const [catalog, run] = await Promise.all([
    read(port, "harnesses?include=lifecycle", 2 * 1024 * 1024, signal),
    read(port, "updates/run", 128 * 1024, signal).catch(() => null)
  ])
  signal.throwIfAborted()
  return projectUpdates(catalog, run)
}

export async function worktree(
  repo,
  { live = false, manageHarnesses = false, reportUpdates = false, frame } = {}
) {
  if (frame && (live || manageHarnesses)) throw new Error("Frames require a read-only worktree")
  const record = worktreeRecord(repo)
  const before = await verify(record)
  const stop = new AbortController()
  const initialUpdates = reportUpdates
    ? updateReport(record.port, AbortSignal.any([stop.signal, AbortSignal.timeout(3000)])).catch(
        () => undefined
      )
    : undefined
  const [navigation, sections, preferences, profiles] = await Promise.all([
    read(record.port, "navigation"),
    read(record.port, "sync/workspace-sections").catch(() => null),
    read(record.port, "sync/client-preferences", 2 * 1024 * 1024).catch(() => null),
    read(record.port, "sandbox-profiles", 1024 * 1024)
      .then(hasSandboxChoices)
      .catch(() => false)
  ])
  const after = await verify(record)
  if (before.id !== after.id || before.machineId !== after.machineId)
    throw new Error("Machine changed while loading workspaces")
  const { routes, ...view } = projectNavigation(after, navigation)
  view.projects = localProjects(after, navigation)
  const selected = frameFolder(frame, after, navigation, view, checkedRead)
  const stars = projectStars({
    repo,
    info: after,
    navigation,
    view,
    preferences,
    get: frame ? undefined : checkedRead
  })
  view.observed_ms = Date.now()
  view.has_sandbox_choices = profiles
  if (reportUpdates) view.has_updates = true
  const pins = pinPanel({
    info: after,
    navigation,
    view,
    preferences,
    store: workspacePins(repo),
    get: frame ? undefined : checkedRead
  })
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
  const sidebar = frame
    ? undefined
    : watchSidebar({
        navigation,
        info: after,
        view,
        routes,
        verifyTab,
        get: checkedRead
      })
  async function write(method, path, body) {
    if (!live) throw new Error("Read-only worktree")
    stop.signal.throwIfAborted()
    await checkMachine()
    const request = {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.any([stop.signal, AbortSignal.timeout(30000)]),
      redirect: "error"
    }
    const response = await fetch("http://127.0.0.1:" + record.port + "/v1/" + path, request)
    const prompt = path.startsWith("sessions/") && path.endsWith("/prompt")
    let allowed = [200, 201]
    if (method === "PATCH" || path === "sessions/wait" || path.endsWith("/archive")) allowed = [200]
    else if (prompt || /^projects\/[a-z0-9_-]+\/worktree-setups$/i.test(path)) allowed = [202]
    if (!allowed.includes(response.status)) {
      await response.body?.cancel()
      throw Object.assign(new Error("No worktree confirmation"), { status: response.status })
    }
    const data = await readJson(response, prompt ? 64 * 1024 : 1024 * 1024)
    await checkMachine()
    stop.signal.throwIfAborted()
    return data
  }
  const rename =
    live || frame
      ? workspaceRename({
          info: after,
          navigation,
          view,
          get: checkedRead,
          patch: live
            ? (id, name) =>
                write("PATCH", "workspaces/" + encodeURIComponent(id), {
                  name,
                  hasCustomName: true
                })
            : undefined,
          refresh: (id) => sidebar?.refresh(id)
        })
      : undefined
  const archives = archiveViews(after, navigation)
  const archived = archives.workspaces.map((row, index) => ({ ...row, archive_rank: index + 1 }))
  async function evidence(from, through, workspace) {
    const { restoreEvidence } = await import("./restore-events.mjs")
    await checkMachine()
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(5000)])
    const response = await fetch("http://127.0.0.1:" + record.port + "/v1/events?since=" + from, {
      headers: { Accept: "text/event-stream" },
      signal,
      redirect: "error"
    })
    const result = await restoreEvidence(response, from, through, workspace)
    await checkMachine()
    return result
  }
  const archiveRows = [...view.workspaces, ...archived]
  let review
  if (frame?.archive || frame?.palette) {
    const { workspaceArchive } = await import("./archive-change.mjs")
    review = workspaceArchive({
      info: after,
      navigation,
      rows: archiveRows,
      repo,
      get: checkedRead
    })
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
      sidebar,
      pins,
      catalog: () => catalog,
      get: checkedRead,
      rename,
      retired: archives.routes,
      archiveOptions: { rows: archiveRows, repo, write, evidence },
      post: (path, body) => write("POST", path, body)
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
  const bots = botDirectory(after, checkedRead, delivery)
  view.bot_access = true
  const pictures = chatPictures(record.port, stop.signal, checkMachine, async (expected) => {
    const fresh = projectNavigation(after, await read(record.port, "navigation"))
    verifyTab(expected, fresh.routes.get(expected.id))
    return read(record.port, "sessions/" + expected.id)
  })
  async function verifiedUpdates(report) {
    const latest = await report
    stop.signal.throwIfAborted()
    if (latest) await checkMachine()
    stop.signal.throwIfAborted()
    return latest
  }
  async function open(id) {
    if (id === "@updates" && reportUpdates && !frame) {
      stop.signal.throwIfAborted()
      await checkMachine()
      const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(7000)])
      const updates = await verifiedUpdates(updateReport(record.port, signal))
      return { ok: true, route: id, updates }
    }
    if (frame?.archive && id.startsWith("@archive-review:")) {
      const key = id.slice("@archive-review:".length)
      const row = archiveRows.find((w) => w.id === key && w.archive_control)
      if (!row) throw new Error("Archive review unavailable")
      const result = await review.change(
        "@archive:" +
          JSON.stringify({ id: key, name: row.name, archived: !!row.archived, ticket: "" })
      )
      if (!result.ok || result.delivery !== "review")
        throw new Error("Workspace not eligible for review")
      return { ...result, ticket: "read-only" }
    }
    if (id.startsWith("archive:")) {
      const expected = archives.routes.get(id)
      if (!expected) throw new Error("Archived tab unavailable")
      return readArchive(expected, after, checkedRead)
    }
    if (id === "@bots") return bots.load()
    if (id.startsWith("bot:")) return bots.open(id)
    if (/^(?:info|media|links):bot:/.test(id)) return bots.panel(id)
    if (/^info:tree:\d{1,4}$/.test(id)) return readDetails(id, inspector, after, checkedRead)
    if (id === "@sidebar" && sidebar) return sidebar.poll()
    if (id === "@harnesses" || id === "@harness-refresh") return harnesses.list(id)
    if (id === "@models" && frame) {
      await selected?.verify()
      const result = await frameCapabilities(checkedRead, frame, selected?.path)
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
    snapshot: { ...view, workspaces: archiveRows },
    initialUpdates: initialUpdates && verifiedUpdates(initialUpdates).catch(() => undefined),
    files,
    verify: selected?.verify ?? checkMachine,
    picture: pictures.load,
    original: pictures.original,
    open,
    favicon,
    submit: delivery?.submit.bind(delivery),
    start: actions?.start,
    archive: actions?.archive,
    rename: live ? rename.change : undefined,
    pin: frame ? undefined : pins.change,
    star: frame ? undefined : stars.change,
    toggle: manageHarnesses ? harnesses.change : undefined,
    async close() {
      stop.abort()
      await files.close()
    }
  }
}
