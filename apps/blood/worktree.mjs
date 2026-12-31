import { activityTarget } from "./activity.mjs"
import { archiveViews, readArchive } from "./archives.mjs"
import { botAgentPages } from "./bot-agent-pages.mjs"
import { botReader } from "./bot-reader.mjs"
import { botSetup } from "./bot-setup.mjs"
import { browserProfile } from "./browser-profile.mjs"
import { ChatHistory, historyRoute } from "./chat-history.mjs"
import { readChatPage } from "./chat-page.mjs"
import { cloneHttp } from "./clone-http.mjs"
import { documentRequest } from "./documents.mjs"
import { draftService } from "./draft-service.mjs"
import { frameFolder } from "./frame-locations.mjs"
import { watchIdleChat } from "./idle-chat.mjs"
import { readDetails } from "./info-panel.mjs"
import { inspectorActivity, inspectorRoute } from "./inspector-activity.mjs"
import { inspectorImages, installImageTab } from "./inspector-images.mjs"
import { Inspector } from "./inspector.mjs"
import { managedConnection, worktreeConnection } from "./local-connection.mjs"
import { machineReader } from "./machine-reader.mjs"
import { projectCatalog } from "./model-catalog.mjs"
import { modelDefaults } from "./model-defaults.mjs"
import { workspacePanes } from "./pane-reader.mjs"
import { chatPictures } from "./picture-sources.mjs"
import { hasSandboxChoices, localProjects } from "./project-choices.mjs"
import { workspaceRename } from "./rename-workspace.mjs"
import { workspaceDocuments } from "./save-document.mjs"
import { savedBrowserPages } from "./saved-browser.mjs"
import { serverReport } from "./settings-developer.mjs"
import { readProjectSettings } from "./settings-storage.mjs"
import { openSettingsTransport, worktreeHarnesses } from "./settings-transport.mjs"
import { sideTargets } from "./side-targets.mjs"
import { sidebarMemory } from "./sidebar-memory.mjs"
import { prepareSidebar, readSidebar, watchSidebar } from "./sidebar.mjs"
import { steeringCatalog } from "./steering.mjs"
import { subagentViews } from "./subagent-views.mjs"
import { treeActions } from "./tree-actions.mjs"
import { treeCommand } from "./tree-commands.mjs"
import { TurnProgress } from "./turn-progress.mjs"
import { updateReport } from "./updates.mjs"
import { workspaceLinks, workspaceLinkRoute } from "./workspace-links.mjs"
import { workspaceMediaRoute } from "./workspace-media.mjs"
import { workspaceRegistry } from "./workspace-registry.mjs"
import { projectNavigation, verifyTab } from "./workspaces.mjs"
import { checkedData, chatReader, read, selectedFiles, worktreeWriter } from "./worktree-http.mjs"
import { worktreeModels } from "./worktree-models.mjs"
import { worktreeProjects } from "./worktree-projects.mjs"
export { hasSandboxChoices, projectCatalog, projectNavigation, verifyTab }
export async function worktree(repo, options = {}) {
  if (options.frame && (options.live || options.manageHarnesses))
    throw new Error("Frames require a read-only worktree")
  return openClient(repo, await worktreeConnection(repo), options)
}
export async function managedClient(home, mode, cloud, connect) {
  const connection = await managedConnection(home, mode)
  return openClient(home, { ...connection, cloud, connect }, { live: mode === "interactive" })
}

async function openClient(
  repo,
  { record, checkMachine, profiles: storage, mode, cloud, connect },
  { live = false, manageHarnesses = false, reportUpdates = false, frame }
) {
  const browsing = mode === "read-only"
  const steering = live ? steeringCatalog() : undefined
  const stop = new AbortController()
  const initialUpdates = reportUpdates
    ? updateReport(record.port, AbortSignal.any([stop.signal, AbortSignal.timeout(3000)])).catch(
        () => undefined
      )
    : undefined
  const [{ navigation, sections, preferences, roster }, profiles] = await Promise.all([
    readSidebar(record.port, frame),
    mode
      ? false
      : read(record.port, "sandbox-profiles", 1024 * 1024)
          .then(hasSandboxChoices)
          .catch(() => false)
  ])
  const after = await checkMachine()
  const { routes, ...view } = projectNavigation(after, navigation)
  view.projects = localProjects(after, navigation)
  const selected = frameFolder(frame, after, navigation, view, checkedRead)
  if (mode) view.connection = mode
  view.observed_ms = Date.now()
  if (!frame) view.inspect_activity = true
  view.has_sandbox_choices = profiles
  if (reportUpdates) view.has_updates = true
  const write = worktreeWriter(record, live, stop, checkMachine)
  const { pins, groups, mirror } = prepareSidebar(
    { repo: storage, info: after, navigation, view, get: frame ? undefined : checkedRead },
    { preferences, roster, sections },
    mode === "interactive" && live && !frame ? write : undefined
  )
  const documents = live
    ? workspaceDocuments({
        info: after,
        record,
        read: checkedRead,
        signal: stop.signal,
        links: (node, text) => inspector.documentLinks(node, text),
        verifyTab
      })
    : undefined
  const inspector = new Inspector(view.workspaces, routes, documents?.observe, documents?.forget)
  if (frame?.["open-image"]) installImageTab(frame, inspector, view.workspaces, routes)
  const images = inspectorImages({
    inspector,
    routes,
    eventCursor: navigation.eventCursor,
    info: after,
    get: checkedRead,
    port: record.port,
    signal: stop.signal,
    frame,
    verifyTab
  })
  const sides = sideTargets(after.id, checkedRead)
  if (!browsing && (!frame || frame["new-tab"] || frame["side-chat"])) {
    for (const row of view.workspaces) sides.register(row, navigation)
  }
  const files = selectedFiles({ record, stop, checkMachine, live, connect }, after.maxUploadBytes)
  async function checkedRead(path, bodyDeadline, load = checkedData, observeHealth) {
    const recordSupport = steering?.begin(path)
    stop.signal.throwIfAborted()
    await checkMachine()
    const data = await load(record.port, path, stop.signal, bodyDeadline)
    await checkMachine(observeHealth)
    stop.signal.throwIfAborted()
    recordSupport?.(data)
    return data
  }
  const checkedChat = chatReader(record, stop, checkMachine)
  const post = live ? (path, body, validate) => write("POST", path, body, validate) : undefined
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
  const defaults =
    mode === "interactive" && live && !frame ? modelDefaults({ storage, info: after }) : undefined
  const projects = worktreeProjects({
    repo,
    defaults,
    profiles: storage,
    info: after,
    navigation,
    view,
    sides,
    preferences,
    get: checkedRead,
    post,
    cloning: live && !frame ? cloneHttp(record, stop, checkMachine) : undefined,
    frame
  })
  const context = { info: after, navigation, view, routes, inspector }
  const registry = workspaceRegistry({
    ...context,
    preferences,
    groups,
    pins,
    sides: browsing ? undefined : sides,
    rename,
    archived,
    projects
  })
  const sidebar = frame
    ? undefined
    : watchSidebar({
        ...context,
        registry,
        mirror,
        verifyTab,
        attentionPost: post,
        get: checkedRead
      })
  const models = worktreeModels({
    live,
    get: checkedRead,
    checkMachine,
    mode,
    selected,
    frame,
    projects,
    defaults
  })
  if (defaults) view.new_chat_defaults = { ...projects.defaults.initial, model: defaults.available }
  const rooms = frame ? undefined : botAgentPages(after, checkedRead, routes)
  let actions
  if (live) {
    const { liveActions } = await import("./live.mjs")
    actions = liveActions({
      rooms,
      quoteText: (route, page, quotes) => history.quoteText(route, page, quotes),
      checkedChat,
      write,
      supportsSteering: steering.supports,
      sides,
      ...context,
      files,
      registry,
      projectNavigation,
      verifyTab,
      sidebar,
      folders: projects.folders,
      catalog: models.catalog,
      skill: models.skill,
      plan: models.plan,
      matchesAccount: defaults?.matches,
      get: checkedRead,
      retired: archives.routes,
      archiveOptions: { rows: archiveRows, repo, write, evidence, retire: mirror?.retire },
      post
    })
  }
  const delivery = actions?.delivery
  const settings = {
    cloud,
    connect,
    storage,
    record,
    info: after,
    signal: stop.signal,
    checkMachine,
    refresh: models.refresh,
    manageHarnesses
  }
  const harnesses = worktreeHarnesses(settings)
  const api = { ...settings, checkedRead, mode, live, projects, registry, sidebar }
  let panel
  if (!frame) panel = models.panel(await openSettingsTransport(api))
  const interactive = live && !browsing && !frame
  if (interactive) Object.assign(view, { settings_write: true, bot_edit: true, git_review: true })
  if (interactive) view.browser_access = true
  view.has_harnesses = !mode
  const managedEditing = mode === "interactive" && interactive
  if (managedEditing && process.platform === "darwin") view.browser_profile = browserProfile(after)
  const directory = { rooms, frame, view, actions, post, write, files }
  const { bots, readBot, calls, media } = await botReader(api, directory, () => fleet)
  const drafts =
    managedEditing && draftService(storage, after, rooms.sessions, bots, { home: repo, files })
  if (drafts) view.draft_storage = true
  const memory = sidebarMemory(
    { storage, mode, info: after, routes, bots },
    registry.destinations,
    archives.routes
  )
  if (memory) view.selected_place = memory.initial
  const idle = frame ? undefined : watchIdleChat(rooms.sessions, checkedRead, bots.idleHome)
  const socket = { port: record.port, signal: stop.signal }
  const transfer = interactive && process.platform === "darwin" && { record, stop, checkMachine }
  const treeContext = { ...context, transfer, frame }
  const tree = treeActions(treeContext, checkedRead, interactive && write, verifyTab)
  if (tree.canImport) view.can_import = true
  if (tree.canTrash) view.can_trash = true
  const setup = {
    info: after,
    get: checkedRead,
    directory: bots,
    write: live ? write : undefined,
    post
  }
  const activity = { ...context, registry, sidebar }
  const overview =
    !frame &&
    inspectorActivity(activity, checkedRead, interactive && post, verifyTab, interactive && write)
  const links = !frame && workspaceLinks(context, checkedRead)
  const savedPages =
    interactive && process.platform === "darwin" && savedBrowserPages(context, checkedRead)
  const pane = interactive && workspacePanes(context, checkedRead, write, socket, managedEditing)
  view.bot_access = true
  async function inspectChat(expected) {
    if (expected.botAgent) return (await rooms.snapshot(expected)).page
    const latest = projectNavigation(after, await checkedRead("navigation"))
    verifyTab(expected, latest.routes.get(expected.id))
    return checkedRead("sessions/" + expected.id)
  }
  const progress = new TurnProgress((path) =>
    read(
      record.port,
      path,
      256 * 1024,
      AbortSignal.any([stop.signal, AbortSignal.timeout(250)]),
      true
    )
  )
  const history = new ChatHistory(checkedRead, inspectChat)
  const agents = frame ? undefined : subagentViews(routes, checkedRead, inspectChat)
  const pictures = chatPictures(
    record.port,
    stop.signal,
    checkMachine,
    (expected, locator) => history.picture(expected, locator, routes),
    frame ? undefined : { context, get: checkedRead, botMedia: media }
  )
  async function verifiedUpdates(report) {
    const latest = await report
    stop.signal.throwIfAborted()
    if (latest) await checkMachine()
    stop.signal.throwIfAborted()
    return latest
  }
  const assets = { files, home: repo, pictures: pictures.remote }
  const fleet = machineReader({ ...api, write }, view, { ...assets, retain: images.retain })
  async function open(id) {
    if (agents && id.startsWith("@subagent:")) return agents.poll(id)
    if (overview && inspectorRoute(id)) return overview.poll(id)
    if (links && workspaceLinkRoute(id)) return links(id)
    if (savedPages && id.startsWith("@saved-page:")) return savedPages(id)
    if (pictures.media && workspaceMediaRoute(id)) return pictures.media.open(id)
    if (id.startsWith("@workspace-picture:")) return images.open(id)
    if (panel && id.startsWith("@settings-panel:")) return panel(id)
    if (id === "@settings-projects" && !frame && projects.inspectProjects)
      return readProjectSettings(id, projects, checkedRead)
    if (id === "@server-preferences" && !frame) return serverReport(checkedRead)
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
      bots.leave()
      const expected = archives.routes.get(id)
      if (!expected) throw new Error("Archived tab unavailable")
      return readArchive(expected, after, checkedRead)
    }
    if (treeCommand(id)) return tree.edit(id)
    const paneReply = pane && pane(id)
    if (paneReply) return paneReply
    const botReply = readBot(id)
    if (botReply) return botReply
    if (/^info:tree:\d{1,4}$/.test(id)) return readDetails(id, inspector, after, checkedRead)
    if (sidebar && ["@sidebar", "@sidebar:alerts", "@sidebar:bots"].includes(id)) {
      const watch = { "@sidebar:alerts": bots.alerts, "@sidebar:bots": bots.watch }
      const reply = sidebar.poll(watch[id])
      return fleet ? fleet.sidebar(reply) : reply
    }
    if (id.startsWith("@skills:") && delivery) return delivery.discoverSkills(id)
    if (id.startsWith("@opening-skills:") && delivery) return models.open(id)
    if (idle && id.startsWith("@idle:")) return idle(id)
    if (!mode && (id === "@harnesses" || id === "@harness-refresh")) return harnesses.list(id)
    if (id === "@models-refresh" || id === "@models" || id.startsWith("@parameters:"))
      return models.open(id)
    if (/^(?:tree|preview|media|links):/.test(id)) {
      await checkMachine()
      const fresh = projectNavigation(after, await read(record.port, "navigation"))
      const route = inspector.request(id, fresh.routes)
      const result = await read(record.port, route)
      await checkMachine()
      return tree.reply(id, result)
    }
    const earlier = !frame && historyRoute(id)
    if (earlier) id = earlier.id
    const detail = id.startsWith("work:") ? id : null
    if (detail) id = activityTarget(detail).chat
    const options = {
      focused: mode === "interactive",
      detail,
      earlier,
      progress,
      agents,
      history,
      actions,
      frame,
      pictures,
      inspector,
      read: (path, limit) => read(record.port, path, limit),
      checkMachine
    }
    if (rooms?.offered(id)) {
      bots.closeHome()
      return rooms.open(id, options)
    }
    const expected = routes.get(id)
    if (!expected) throw new Error("Unknown workspace tab")
    bots.leave()
    await checkMachine()
    const listing = await read(record.port, "navigation")
    const fresh = projectNavigation(after, listing)
    verifyTab(expected, fresh.routes.get(id))
    if (expected.path) {
      if (earlier) throw new Error("Expected a chat")
      const file = await read(record.port, documentRequest(expected))
      await checkMachine()
      documentRequest(expected)
      return inspector.document(expected, file)
    }
    const page = await read(record.port, "sessions/" + id)
    const reply = await readChatPage(expected, listing, page, options)
    if (overview && !detail && !earlier) overview.offer(expected, listing, page, reply, fresh)
    return reply
  }
  async function favicon(reference) {
    if (!/^[0-9a-f]{64}$/.test(reference)) throw new Error("Invalid favicon reference")
    return read(record.port, "browser/state/favicons/" + reference, 192 * 1024)
  }
  return {
    profiles: storage,
    fleet,
    snapshot: { ...view, workspaces: archiveRows },
    memory,
    defaults: models.change,
    initialUpdates: initialUpdates && verifiedUpdates(initialUpdates).catch(() => undefined),
    files,
    verify: async () => {
      if (selected) await selected.verify()
      else await checkMachine()
      await images.verify()
    },
    ...pictures.callbacks,
    markup: interactive ? pictures.markup : undefined,
    ...(frame ? {} : { workspaceOriginal: images.original }),
    open: drafts ? drafts.conversations(open) : open,
    draft: drafts ? drafts.request : undefined,
    favicon: mode ? undefined : favicon,
    botForm: frame || browsing ? undefined : botSetup(setup),
    submit: delivery?.submit.bind(delivery),
    dismissBot: interactive ? delivery.dismissBot.bind(delivery) : undefined,
    answer: actions?.questions.answer,
    queue: actions?.queue.apply,
    goal: actions?.goals.apply,
    stop: actions?.stops.apply,
    retry: actions?.retries.apply,
    saveDocument: documents?.saveDocument,
    config: actions?.config.apply,
    mode: actions?.config.mode,
    fork: actions?.forks.apply,
    plan: actions?.plans.apply,
    start: actions?.start,
    archive: actions?.archive,
    attention: browsing ? undefined : sidebar?.attention,
    botRead: bots.read,
    call: calls?.request,
    relative: overview?.action,
    rename: live ? rename.change : undefined,
    pin: frame ? undefined : (line) => pins.change(line, groups.pinContext),
    section: frame ? undefined : groups.change,
    star: projects.star,
    addProject: browsing ? undefined : projects.addProject,
    toggle: manageHarnesses ? harnesses.change : undefined,
    async close() {
      if (calls) await calls.close()
      stop.abort()
      await pictures.close()
      await files.close()
    }
  }
}
