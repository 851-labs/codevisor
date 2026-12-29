import { workspaceArchive } from "./archive-change.mjs"
import { archiveViews } from "./archives.mjs"
import { configActions } from "./config-actions.mjs"
import { verifiedSession } from "./conversation.mjs"
import { Delivery } from "./delivery.mjs"
import { checkSavedConfiguration } from "./launch-config.mjs"
import { launchProjects } from "./launch-project.mjs"
import { Launcher } from "./launch.mjs"
import { questionActions } from "./question-actions.mjs"
import { queueActions } from "./queue-actions.mjs"
import { groupedWorkspaces } from "./sections.mjs"
import { assignProjectGroups } from "./sidebar-groups.mjs"
import { stopActions } from "./stop-actions.mjs"

export function liveActions({
  checkedChat,
  write,
  supportsSteering,
  folders,
  sides,
  info,
  navigation,
  view,
  routes,
  inspector,
  groups,
  preferences,
  projectNavigation,
  verifyTab,
  sidebar,
  pins,
  rename,
  retired,
  archiveOptions,
  catalog,
  files,
  get,
  post
}) {
  const owners = new WeakMap()
  async function check(route) {
    if (routes.get(route.id) !== route) throw new Error("Chat closed")
    const snapshot = await checkedChat(route.id)
    const { navigation: listing, page } = snapshot
    const owner = owners.get(route)
    if (owner) await sides.verify(owner.side, listing, owner.worktree)
    verify(route, listing, page)
    return snapshot
  }
  function verify(route, listing, page) {
    if (routes.get(route.id) !== route) throw new Error("Chat closed")
    verifyTab(route, projectNavigation(info, listing).routes.get(route.id))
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
    supportsSteering,
    files,
    check,
    inspect: (session) => checkSavedConfiguration(get, session),
    post: (id, body, validate) => post("sessions/" + id + "/prompt", body, validate)
  })
  const server = info.id
  const listed = new Set(view.workspaces.map((w) => w.id))
  function activeOrder(fresh, id, listing) {
    assignProjectGroups(fresh.workspaces, info, listing, preferences, view.projects)
    const rows = fresh.workspaces.filter((w) => listed.has(w.id) || w.id === id)
    return groups ? groups.project(rows, listing).workspaces : groupedWorkspaces(rows)
  }
  function registerActive(entry, listing) {
    inspector.register([entry], routes)
    sides?.register(entry, listing)
    listed.add(entry.id)
    sidebar?.register(entry, listing)
    pins?.register(entry, listing)
    groups?.register(entry, listing)
    rename?.register(entry, listing)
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
      listed.delete(id)
      sides?.remove(id)
      sidebar?.remove(id)
      pins?.remove(id)
      groups?.remove(id)
      workspace.archive_rank = index + 1
    } else registerActive(workspace, listing)
    const pinned = pins?.current?.()?.filter((key) => listed.has(key))
    return { workspace, before: order[index + 1]?.id ?? "", pinned }
  }
  const archive = archiveOptions
    ? workspaceArchive({ ...archiveOptions, info, navigation, get, replace })
    : undefined
  const launcher = new Launcher({
    sides,
    server,
    get,
    post,
    catalog,
    files,
    delivery,
    projects: folders ?? launchProjects(view.projects, server, navigation),
    register(plan, listing) {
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
        inspector.register([workspace], combined)
        if (!side.folder || workspace.home.folder !== side.folder)
          throw new Error("Unexpected side chat folder")
        routes.set(route.id, route)
        owners.set(route, { side: plan.side, worktree: plan.worktree })
        return {
          route,
          side,
          confirm() {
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
      archive?.register(entry, listing)
      return { route, workspace: entry, before: order[index + 1]?.id }
    }
  })
  view.launch = launcher.ticket
  const questions = questionActions({ routes, delivery, check, post })
  const queue = queueActions({ routes, delivery, check, verify, write, supportsSteering })
  return {
    delivery,
    questions,
    queue,
    archive: archive?.change,
    config: configActions({ routes, delivery, check, verify, write }),
    stops: stopActions({ routes, delivery, check, verify, write }),
    start: launcher.start.bind(launcher)
  }
}
