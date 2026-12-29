import { groupedWorkspaces } from "./sections.mjs"
import { planArrivals } from "./sidebar-arrivals.mjs"
import { assignProjectGroups } from "./sidebar-groups.mjs"

export function workspaceRegistry({
  info,
  view,
  routes,
  inspector,
  preferences,
  groups,
  pins,
  sides,
  rename,
  archived = [],
  projects
}) {
  const listed = new Set(view.workspaces.map((row) => row.id))
  const reserved = new Set(archived.map((row) => row.id.toLowerCase()))
  let archive
  let launcher

  function order(fresh, id, listing) {
    assignProjectGroups(fresh.workspaces, info, listing, preferences, view.projects)
    const rows = fresh.workspaces.filter((row) => listed.has(row.id) || row.id === id)
    return groups ? groups.project(rows, listing).workspaces : groupedWorkspaces(rows)
  }

  function add(row, listing) {
    inspector.register([row], routes)
    sides?.register(row, listing)
    listed.add(row.id)
    reserved.delete(row.id.toLowerCase())
    pins?.register(row, listing)
    groups?.register(row, listing)
    rename?.register(row, listing)
    archive?.register(row, listing)
  }

  function remove(id) {
    listed.delete(id)
    reserved.add(id.toLowerCase())
    sides?.remove(id)
    pins?.remove(id)
    groups?.remove(id)
  }

  function prepare(input) {
    const { listing, fresh } = input
    const update = projects?.discover(listing)
    const projectList = update?.projects ?? view.projects
    assignProjectGroups(fresh.workspaces, info, listing, preferences, projectList)
    const staged = planArrivals({
      ...input,
      routes,
      reserved,
      listed,
      pending: launcher?.reservation,
      groups
    })
    return {
      ...staged,
      projects: update?.page,
      install() {
        update?.install()
        for (const row of staged.additions) {
          for (const tab of [row.home, ...row.tabs]) routes.set(tab.id, fresh.routes.get(tab.id))
          add(row, listing)
        }
        for (const [id, tabs] of staged.tabs) {
          for (const tab of tabs) routes.set(tab.id, fresh.routes.get(tab.id))
          inspector.register([{ id, tabs }], routes)
        }
      }
    }
  }

  return {
    listed,
    order,
    add,
    remove,
    prepare,
    pinned: () => pins?.current?.()?.filter((key) => listed.has(key)),
    bind(active, launches) {
      archive = active
      launcher = launches
    }
  }
}
