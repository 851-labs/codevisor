import { workspaceArchive } from "./archive-change.mjs"
import { archiveViews } from "./archives.mjs"
import { Delivery } from "./delivery.mjs"
import { launchProjects } from "./launch-project.mjs"
import { Launcher } from "./launch.mjs"
import { groupedWorkspaces } from "./sections.mjs"

export function liveActions({
  info,
  navigation,
  view,
  routes,
  inspector,
  sections,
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
  const delivery = new Delivery({
    files,
    async check(route) {
      if (routes.get(route.id) !== route) throw new Error("Chat closed")
      const chat = "sessions/" + route.id
      const [listing, page, queue] = await Promise.all([
        get("navigation"),
        get(chat),
        get(chat + "/queue")
      ])
      if (routes.get(route.id) !== route) throw new Error("Chat closed")
      verifyTab(route, projectNavigation(info, listing).routes.get(route.id))
      return { navigation: listing, page, queue }
    },
    post: (id, body) => post("sessions/" + id + "/prompt", body)
  })
  const server = info.id
  const listed = new Set(view.workspaces.map((w) => w.id))
  function activeOrder(fresh, id) {
    return groupedWorkspaces(
      fresh.workspaces.filter((w) => listed.has(w.id) || w.id === id),
      sections
    )
  }
  function registerActive(entry, listing) {
    inspector.register([entry], routes)
    listed.add(entry.id)
    sidebar?.register(entry, listing)
    pins?.register(entry, listing)
    rename?.register(entry, listing)
  }
  function replace(id, listing, archived) {
    const fresh = archived ? archiveViews(info, listing) : projectNavigation(info, listing)
    const order = archived ? fresh.workspaces : activeOrder(fresh, id)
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
      sidebar?.remove(id)
      pins?.remove(id)
      workspace.archive_rank = index + 1
    } else registerActive(workspace, listing)
    const pinned = pins?.current?.()?.filter((key) => listed.has(key))
    return { workspace, before: order[index + 1]?.id ?? "", pinned }
  }
  const archive = archiveOptions
    ? workspaceArchive({ ...archiveOptions, info, navigation, get, replace })
    : undefined
  const launcher = new Launcher({
    server,
    get,
    post,
    catalog,
    files,
    delivery,
    projects: launchProjects(view.projects, server, navigation),
    register(plan, listing) {
      const fresh = projectNavigation(info, listing)
      const route = fresh.routes.get(plan.session)
      const order = activeOrder(fresh, plan.workspace)
      const index = order.findIndex((w) => w.id === plan.workspace)
      const workspace = order[index]
      if (
        !route ||
        !workspace ||
        workspace.home?.id !== plan.session ||
        route.workspaceId !== plan.workspace ||
        route.projectId !== plan.project ||
        route.root !== plan.path ||
        route.pane !== plan.session ||
        route.serverId !== server ||
        routes.has(plan.session) ||
        listed.has(workspace.id)
      )
        throw new Error("Unverified chat")
      const entry = { ...workspace, tabs: [] }
      routes.set(route.id, route)
      registerActive(entry, listing)
      archive?.register(entry, listing)
      return { route, workspace: entry, before: order[index + 1]?.id }
    }
  })
  view.launch = launcher.ticket
  return { delivery, archive: archive?.change, start: launcher.start.bind(launcher) }
}
