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
      const order = groupedWorkspaces(
        fresh.workspaces.filter((w) => listed.has(w.id) || w.id === plan.workspace),
        sections
      )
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
      inspector.register([entry], routes)
      listed.add(workspace.id)
      sidebar?.register(entry, listing)
      pins?.register(entry, listing)
      rename?.register(entry, listing)
      return { route, workspace: entry, before: order[index + 1]?.id }
    }
  })
  view.launch = launcher.ticket
  return { delivery, start: launcher.start.bind(launcher) }
}
