import { workspaceArchive } from "./archive-change.mjs"
import { archiveViews } from "./archives.mjs"
import { projectSkills } from "./composer-skills.mjs"
import { configActions } from "./config-actions.mjs"
import { verifiedSession } from "./conversation.mjs"
import { Delivery } from "./delivery.mjs"
import { forkActions } from "./fork-chat.mjs"
import { goalActions } from "./goal-actions.mjs"
import { checkSavedConfiguration } from "./launch-config.mjs"
import { launchProjects } from "./launch-project.mjs"
import { Launcher } from "./launch.mjs"
import { planActions } from "./plan-review.mjs"
import { questionActions } from "./question-actions.mjs"
import { queueActions } from "./queue-actions.mjs"
import { retryActions } from "./retry-actions.mjs"
import { stopActions } from "./stop-actions.mjs"

export function liveActions({
  checkedChat,
  quoteText,
  write: baseWrite,
  rooms,
  supportsSteering,
  folders,
  sides,
  info,
  navigation,
  view,
  routes,
  inspector,
  registry,
  projectNavigation,
  verifyTab,
  sidebar,
  retired,
  archiveOptions,
  catalog,
  skill,
  plan: planMode,
  matchesAccount,
  files,
  get,
  post: basePost
}) {
  const sessions = rooms?.sessions ?? routes
  const write = rooms ? rooms.writer(baseWrite) : baseWrite
  const post = rooms ? (path, body, validate) => write("POST", path, body, validate) : basePost
  const owners = new WeakMap()
  async function check(route) {
    if (sessions.get(route.id) !== route) throw new Error("Chat closed")
    const snapshot = await checkedChat(route.id, route.botAgent ? "agent" : undefined)
    if (route.botAgent) rooms.verify(route, snapshot.navigation, snapshot.page, snapshot.bots)
    const { navigation: listing, page } = snapshot
    const owner = owners.get(route)
    if (owner) await sides.verify(owner.side, listing, owner.worktree)
    verify(route, listing, page)
    return snapshot
  }
  function verify(route, listing, page) {
    if (sessions.get(route.id) !== route) throw new Error("Chat closed")
    if (!route.botAgent) verifyTab(route, projectNavigation(info, listing).routes.get(route.id))
    const session = verifiedSession(route, page)
    if (
      session.archivedAt ||
      session.isArchived ||
      session.checkoutId !== route.checkout ||
      session.cwd !== route.root ||
      (owners.has(route) && session.createdBy !== "user")
    )
      throw new Error("Chat moved")
  }
  const delivery = new Delivery({
    quoteText,
    skills: (route) => projectSkills(get, route),
    supportsSteering,
    files,
    check,
    inspect: (session) => checkSavedConfiguration(get, session),
    post: (id, body, validate, positions, route) => {
      if (route?.botAgent && sessions.get(id) !== route) throw new Error("Agent closed")
      const path = "sessions/" + id + "/prompt"
      if (positions) return write("POST", path, body, validate, { positions })
      return post(path, body, validate)
    }
  })
  const server = info.id
  const { listed, order: activeOrder } = registry
  function registerActive(entry, listing) {
    registry.add(entry, listing)
    sidebar?.register(entry, listing)
  }
  function replace(id, listing, archived) {
    const fresh = archived ? archiveViews(info, listing) : projectNavigation(info, listing)
    const order = archived ? fresh.workspaces : activeOrder(fresh, id, listing)
    const index = order.findIndex((row) => row.id === id)
    const workspace = order[index]
    if (!workspace) throw new Error("Workspace no longer listed")
    const current = archived ? retired : routes
    const incoming = Array.from(fresh.routes).filter(([, entry]) => entry.workspaceId === id)
    for (const [key] of incoming) {
      if (current.has(key) && current.get(key).workspaceId !== id)
        throw new Error("Conflicting tab")
    }
    for (const tab of workspace.tabs) {
      if (archived) {
        const pane = tab.id.slice("archive:".length)
        const old = Array.from(routes.values()).find((r) => r.workspaceId === id && r.pane === pane)
        if (old) tab.previous = old.id
        else if (tab.kind === "terminal") tab.previous = "terminal:" + pane
      } else {
        const pane = fresh.routes.get(tab.id)?.pane ?? tab.id.split(":")[1]
        const previous = "archive:" + pane
        if (pane && retired.get(previous)?.workspaceId === id) tab.previous = previous
      }
    }
    for (const table of [routes, retired])
      for (const [key, route] of table) if (route.workspaceId === id) table.delete(key)
    for (const [key, entry] of incoming) current.set(key, entry)
    if (archived) {
      registry.remove(id, workspace)
      sidebar?.remove(id)
      workspace.archive_rank = index + 1
    } else registerActive(workspace, listing)
    const pinned = registry.pinned()
    return { workspace, before: order[index + 1]?.id ?? "", pinned }
  }
  const archive = archiveOptions
    ? workspaceArchive({ ...archiveOptions, info, navigation, get, replace })
    : undefined
  function register(plan, listing) {
    const fresh = projectNavigation(info, listing)
    const route = fresh.routes.get(plan.session)
    const order = activeOrder(fresh, plan.workspace, listing)
    const index = order.findIndex((w) => w.id === plan.workspace)
    const workspace = order[index]
    if (
      !route ||
      !workspace ||
      route.workspaceId !== plan.workspace ||
      route.projectId !== plan.project ||
      route.root !== plan.path ||
      route.pane !== plan.session ||
      route.serverId !== server ||
      routes.has(plan.session)
    )
      throw new Error("Unverified chat")
    if (plan.side) {
      const side = workspace.tabs.find((tab) => tab.id === plan.session)
      if (!side || !listed.has(workspace.id) || workspace.home?.id !== plan.main)
        throw new Error("Side chat changed")
      const combined = new Map(routes).set(route.id, route)
      inspector.register([workspace], combined, listing)
      if (!side.folder || workspace.home.folder !== side.folder)
        throw new Error("Unexpected side chat folder")
      routes.set(route.id, route)
      owners.set(route, { side: plan.side, worktree: plan.worktree })
      return {
        route,
        side,
        confirm() {
          registry.addTabs(workspace.id, [side], listing)
          sidebar?.register(workspace, listing)
          archive?.register(workspace, listing)
        },
        cancel() {
          if (routes.get(route.id) === route) routes.delete(route.id)
          owners.delete(route)
        }
      }
    }
    if (workspace.home?.id !== plan.session || listed.has(workspace.id))
      throw new Error("Unexpected workspace")
    const entry = { ...workspace, tabs: [] }
    routes.set(route.id, route)
    registerActive(entry, listing)
    return { route, workspace: entry, before: order[index + 1]?.id }
  }
  const launcher = new Launcher({
    info,
    sides,
    server,
    get,
    post,
    catalog,
    skill,
    plan: planMode,
    matchesAccount,
    files,
    delivery,
    check,
    projects: folders ?? launchProjects(view.projects, server, navigation),
    register
  })
  registry.bind(archive, launcher)
  view.launch = launcher.ticket
  const questions = questionActions({ routes: sessions, delivery, check, post, checkedChat, write })
  const queue = queueActions({
    routes: sessions,
    delivery,
    check,
    verify,
    write,
    supportsSteering,
    files
  })
  return {
    delivery,
    questions,
    queue,
    archive: archive?.change,
    forks: forkActions({
      routes,
      delivery,
      check,
      verify,
      checkedChat,
      write,
      project: (listing) => projectNavigation(info, listing),
      register
    }),
    plans: planActions({ routes: sessions, delivery, check, verify, write, get }),
    goals: goalActions({ routes: sessions, delivery, check, verify, write, get }),
    config: configActions({ routes: sessions, delivery, check, verify, write, get }),
    stops: stopActions({ routes: sessions, delivery, check, verify, write }),
    retries: retryActions({ routes, delivery, check, verify, write }),
    start: launcher.start.bind(launcher)
  }
}
