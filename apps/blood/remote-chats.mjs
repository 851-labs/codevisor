import { activityTarget } from "./activity.mjs"
import { ChatHistory, historyRoute } from "./chat-history.mjs"
import { readChatPage } from "./chat-page.mjs"
import { draftService } from "./draft-service.mjs"
import { connectedFeed } from "./feed-sources.mjs"
import { gitReview, reviewRoute } from "./git-review.mjs"
import { watchIdleChat } from "./idle-chat.mjs"
import { verifiedDetails } from "./info-panel.mjs"
import { inspectorActivity, inspectorRoute } from "./inspector-activity.mjs"
import { launchProjects } from "./launch-project.mjs"
import { liveActions } from "./live.mjs"
import { modelDefaults } from "./model-defaults.mjs"
import { modelFavorites } from "./model-favorites.mjs"
import { modelScope } from "./model-scope.mjs"
import { pickerSettings } from "./picker-settings.mjs"
import { projectDefaults } from "./project-defaults.mjs"
import { projectStars } from "./project-stars.mjs"
import { validId } from "./records.mjs"
import { connectedArchives } from "./remote-archives.mjs"
import { remoteCheckouts } from "./remote-checkout.mjs"
import { machineRegistry } from "./remote-navigation.mjs"
import { connectedProjects, remoteProjects } from "./remote-projects.mjs"
import { remoteUploadLimit } from "./remote-routes.mjs"
import { remoteTransport } from "./remote-transport.mjs"
import { remoteTree, treeInfo, treeRead } from "./remote-tree.mjs"
import { workspaceRename } from "./rename-workspace.mjs"
import { sideTargets } from "./side-targets.mjs"
import { steeringCatalog } from "./steering.mjs"
import { subagentViews } from "./subagent-views.mjs"
import { terminalScreens } from "./terminal-screens.mjs"
import { TurnProgress } from "./turn-progress.mjs"
import { workspaceLinks, workspaceLinkRoute } from "./workspace-links.mjs"
import { workspaceMediaRoute } from "./workspace-media.mjs"
import { projectNavigation, verifyTab } from "./workspaces.mjs"
import { worktreeModels } from "./worktree-models.mjs"

function requireOwner(value) {
  if (!value) throw new Error("The remote workspace changed.")
}

function workspaceReader(scope) {
  return (info, listing) => {
    const visible = {
      ...listing,
      panes: listing.panes.filter(
        (p) => ["chat", "terminal"].includes(p?.paneType) && p.providerId === "codevisor"
      )
    }
    const data = projectNavigation(info, visible)
    const { routes } = data
    for (const [id, route] of routes) {
      if (!route.root || !validId(route.id) || !validId(route.checkout)) routes.delete(id)
      else scope.bind(route)
    }
    data.workspaces = data.workspaces.filter((row) => validId(row.id) && routes.has(row.home?.id))
    for (const row of data.workspaces) {
      row.tabs = row.tabs.filter((tab) => tab.kind === "terminal" || routes.has(tab.id))
      const owner = routes.get(row.home.id)
      row.browser_disabled = true
      row.project_group = owner.projectId
      row.no_project = listing.projects.some(
        (p) => p.id === owner.projectId && p.isScratch === true
      )
      row.branch = ""
    }
    return data
  }
}

async function room(transport, target, storage, assets) {
  const { write, read, checkedChat, requireLive } = transport
  const scope = remoteCheckouts(transport.info, target, transport.sandbox)
  const { info } = scope
  const steering = steeringCatalog()
  async function get(path, deadline, _limit, onLatency) {
    const start = onLatency && performance.now()
    const record = steering.begin(path)
    const body = await transport.get(path, deadline)
    onLatency?.(performance.now() - start)
    record?.(body)
    return body
  }
  const project = workspaceReader(scope)
  const tree = remoteTree({
    retain: assets?.retain,
    get,
    transport,
    current: (id) => routes.get(id),
    async inspect(expected) {
      const fresh = project(info, await get("navigation"))
      verifyTab(expected, fresh.routes.get(expected.id))
    }
  })
  const navigation = await get("navigation")
  const { routes, ...view } = project(info, navigation)
  view.projects = connectedProjects(info, navigation, transport.sandbox)
  const maximum = info.maxUploadBytes
  const limit =
    assets?.files && Number.isSafeInteger(maximum) && maximum > 0
      ? Math.min(maximum, remoteUploadLimit)
      : 0
  view.upload_limit = limit
  const files = limit ? assets.files.destination(transport.upload, limit) : undefined
  const folders = launchProjects(view.projects, info.id, navigation, transport.sandbox)
  const defaults = modelDefaults({ storage, info })
  const picker = storage && pickerSettings(modelFavorites(storage), true)
  const sides = sideTargets(info.id, get, info)
  const settings = modelScope({ info, navigation, projects: view.projects, sides, get, defaults })
  const choices = { settings }
  function updatePreferences(listing, projects) {
    if (!transport.sandbox && storage) {
      choices.defaults = projectDefaults({ storage, info, navigation: listing, projects, get })
      const options = { projects }
      choices.stars = projectStars({ repo: storage, info, navigation: listing, view: options, get })
      delete options.projects
      view.project_preferences = options
      return options
    }
    return undefined
  }
  updatePreferences(navigation, view.projects)
  const models = worktreeModels({
    mode: "interactive",
    live: true,
    get,
    checkMachine: requireLive,
    projects: choices,
    defaults
  })
  const terminal = terminalScreens(
    {
      info,
      navigation,
      view,
      routes,
      project,
      terminalAdded: (...args) => registry.terminalAdded(...args)
    },
    get,
    write,
    {
      signal: transport.signal,
      terminal: transport.terminal,
      checkInput: transport.checkMachine
    }
  )
  const rename = transport.sandbox
    ? undefined
    : workspaceRename({
        info,
        navigation,
        view,
        get,
        verify(id, listing) {
          const row = view.workspaces.find((item) => item.id === id)
          const main = row?.home?.id
          const previous = routes.get(main)
          if (!row?.rename || !previous || previous.workspaceId !== id) return false
          const fresh = project(info, listing)
          verifyTab(previous, fresh.routes.get(main))
          return fresh.workspaces.some((item) => item.id === id && item.home?.id === main)
        },
        writeName(id, name, verify) {
          return write(
            "PATCH",
            "workspaces/" + id,
            { name, hasCustomName: true },
            verify,
            "workspace-name"
          )
        }
      })
  const archives = connectedArchives(transport, info, routes, (...args) =>
    registry.prepare(...args)
  )
  const registry = machineRegistry({
    archives,
    rename,
    sides,
    terminal,
    tree,
    transport,
    info,
    view,
    navigation,
    project,
    routes,
    folders,
    settings,
    updatePreferences
  })
  async function inspect(expected) {
    const listing = await get("navigation")
    verifyTab(expected, project(info, listing).routes.get(expected.id))
    return get("sessions/" + expected.id)
  }
  const drafts = draftService(storage, info, routes, undefined, assets?.home ? assets : undefined)
  const gallery = {
    info,
    navigation,
    routes,
    projectNavigation: project,
    inspector: { owner: (root, scopeRoutes) => tree.owner(root, scopeRoutes, undefined, false) }
  }
  const links = workspaceLinks(gallery, get)
  const history = new ChatHistory(get, inspect)
  const review = gitReview(tree, info, get)
  const agents = subagentViews(routes, get, inspect)
  const feed = connectedFeed(transport, info, files, assets, routes)
  const pictures = assets?.pictures?.({
    botMedia: feed?.media,
    signal: transport.signal,
    async verify() {
      await transport.ready()
      if (transport.signal.aborted) throw new Error("Session closed.")
    },
    async inspect(expected, locator) {
      await transport.checkMachine()
      return history.picture(expected, locator, routes)
    },
    gallery: { context: gallery, get },
    download: transport.download
  }) ?? { offer() {} }
  const progress = new TurnProgress((path) => read(path, 256 * 1024, AbortSignal.timeout(2000)))
  const idle = watchIdleChat(routes, get)
  const post = (path, body, validate) => write("POST", path, body, validate)
  const inspector = {
    register(rows, all, listing) {
      for (const row of rows) {
        const home = row.home ?? view.workspaces.find((item) => item.id === row.id)?.home
        tree.assign({ ...row, home }, all, listing)
      }
    }
  }
  const overview = inspectorActivity(
    { info, routes, project, registry, inspector, manageAgents: !transport.sandbox },
    get,
    post,
    verifyTab,
    write
  )
  const actions = liveActions({
    sides,
    inspector,
    files,
    info,
    navigation,
    routes,
    view,
    get,
    write,
    checkedChat,
    post,
    quoteText: (route, page, quotes) => history.quoteText(route, page, quotes),
    supportsSteering: steering.supports,
    registry,
    folders,
    projectNavigation: project,
    verifyTab,
    catalog: models.catalog,
    skill: models.skill,
    plan: models.plan,
    matchesAccount: defaults.matches
  })
  if (transport.sandbox) actions.forks = undefined
  const { delivery } = actions

  async function open(route) {
    if (route.startsWith("archive:")) return archives.open(route)
    if (route.startsWith("@terminal")) return terminal(route)
    if (route.startsWith("@workspace-picture:"))
      return tree.picture(route.slice("@workspace-picture:".length))
    if (
      route === "@models" ||
      route === "@models-refresh" ||
      route.startsWith("@parameters:") ||
      route.startsWith("@opening-skills:")
    ) {
      const reply = await models.open(route)
      picker?.models(reply)
      return reply
    }
    if (route.startsWith("@skills:")) return delivery.discoverSkills(route)
    if (route.startsWith("@idle:")) return idle(route)
    if (reviewRoute(route)) return review(route)
    if (inspectorRoute(route)) return overview.poll(route)
    if (workspaceLinkRoute(route)) return links(route)
    if (workspaceMediaRoute(route)) return pictures.media?.open(route) ?? { route, ok: false }
    if (treeInfo(route))
      return verifiedDetails(route, get, async () => {
        const listing = await get("navigation")
        const fresh = project(info, listing)
        return { listing, owner: tree.owner(route.slice(5), fresh.routes, listing, false) }
      })
    if (treeRead(route)) return tree.open(route)
    if (route.startsWith("@subagent:")) return agents.poll(route)
    const earlier = historyRoute(route)
    const detail = route.startsWith("work:") ? route : undefined
    const id = earlier?.id ?? (detail ? activityTarget(detail).chat : route)
    const expected = routes.get(id)
    requireOwner(expected)
    const [listing, page] = await Promise.all([get("navigation"), get("sessions/" + id)])
    const fresh = project(info, listing)
    verifyTab(expected, fresh.routes.get(id))
    const reply = await readChatPage(expected, listing, page, {
      focused: true,
      agents,
      detail,
      earlier,
      progress,
      history,
      actions,
      read,
      checkMachine: requireLive,
      pictures,
      inspector: { links: () => [] }
    })
    if (!detail && !earlier) overview.offer(expected, listing, page, reply, fresh)
    return reply
  }

  const callbacks = {
    ...(!transport.sandbox &&
      storage && {
        async defaults(line) {
          await transport.checkMachine()
          return models.change(line)
        }
      }),
    async star(line) {
      if (!choices.stars) return undefined
      await transport.checkMachine()
      const reply = await choices.stars.change(line)
      if (reply.ok) view.project_preferences.project_stars = reply.project_stars
      return reply
    },
    async favorite(line) {
      await transport.checkMachine()
      return picker?.change(line)
    },
    ...(rename && { rename: rename.change }),
    ...(archives.actions && {
      async archive(line) {
        const reply = await archives.actions.change(line)
        if (reply.workspace && !reply.workspace.archived)
          reply.workspace.side_launch = registry.ticket
        return reply
      }
    }),
    ...(!transport.sandbox && { directory: remoteProjects(info, transport, registry) }),
    attention: registry.attention,
    relative: overview.action,
    fork: actions.forks?.apply,
    saveDocument: tree.saveDocument,
    submit: delivery.submit.bind(delivery),
    answer: actions.questions.answer,
    queue: actions.queue.apply,
    goal: actions.goals.apply,
    stop: actions.stops.apply,
    retry: actions.retries.apply,
    config: actions.config.apply,
    mode: actions.config.mode,
    plan: actions.plans.apply,
    start: actions.start
  }

  const run =
    (fn) =>
    async (...args) => {
      await transport.ready()
      const result = await fn(...args)
      requireLive()
      return result
    }
  await transport.checkMachine()
  return {
    routes,
    prepare: registry.prepare,
    feed,
    settings: transport.settings && {
      ...transport.settings,
      projects: {
        ...transport.settings.projects,
        updateBase: (...args) => registry.updateBase(...args)
      },
      id: transport.info.id,
      machineId: transport.info.machineId,
      kind: transport.info.kind,
      name: assets?.machineName
    },
    updates: transport.updates && {
      ...transport.updates,
      id: transport.info.id,
      name: assets?.machineName
    },
    snapshot: () => ({
      ...view,
      workspaces: [...view.workspaces, ...archives.rows],
      launch: registry.ticket,
      ...(choices.defaults && {
        new_chat_defaults: { ...choices.defaults.initial, model: defaults.available }
      })
    }),
    open: run(drafts.conversations(open)),
    callbacks: {
      ...Object.fromEntries(Object.entries(callbacks).map(([name, fn]) => [name, run(fn)])),
      draft: drafts.request
    },
    check: async () => {
      await transport.ready()
      await transport.checkMachine()
    },
    close: transport.close
  }
}

export async function remoteChats(options, target) {
  const transport = await remoteTransport(options, target)
  try {
    return await room(transport, target, options.storage, options.assets)
  } catch (error) {
    transport.close()
    throw error
  }
}
