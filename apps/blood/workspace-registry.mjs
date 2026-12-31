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
  const destinations = [...view.workspaces, ...archived]
  let archive
  let launcher

  function remember(row) {
    const index = destinations.findIndex((w) => w.id === row.id)
    if (index < 0) destinations.push(row)
    else destinations[index] = row
  }

  function addTabs(id, tabs) {
    const row = destinations.find((w) => w.id === id && !w.archived)
    if (row) remember({ ...row, tabs: [...row.tabs, ...tabs] })
  }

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
    remember(row)
  }

  function remove(id, replacement) {
    listed.delete(id)
    reserved.add(id.toLowerCase())
    sides?.remove(id)
    pins?.remove(id)
    groups?.remove(id)
    const index = destinations.findIndex((w) => w.id === id)
    if (replacement?.archived && replacement.id === id) remember(replacement)
    else if (index >= 0) destinations.splice(index, 1)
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
          addTabs(id, tabs)
        }
      }
    }
  }

  return {
    listed,
    destinations,
    addTabs,
    updateChat(workspace, id, title) {
      const row = destinations.find((w) => w.id === workspace && !w.archived)
      if (!row) return
      const tabs =
        title === undefined
          ? row.tabs.filter((t) => t.id !== id)
          : row.tabs.map((t) => (t.id === id ? { ...t, title } : t))
      remember({ ...row, tabs })
    },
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
