import { isDeepStrictEqual } from "node:util"

import { sidebarAttention } from "./attention.mjs"
import { launchProjects } from "./launch-project.mjs"
import { machineProjectGroups } from "./project-choices.mjs"
import { sidebarPacket } from "./project-packets.mjs"
import { remoteNotices } from "./remote-notices.mjs"
import { connectedProjects } from "./remote-projects.mjs"
import { completeListing } from "./sidebar-arrivals.mjs"
import { verifyTab, workspaceTabLimit } from "./workspaces.mjs"

function requireCurrent(value) {
  if (!value) throw new Error("Remote navigation changed.")
}

function cursor(listing) {
  const at = listing.eventCursor
  requireCurrent(Number.isSafeInteger(at) && at >= 0 && completeListing(listing))
  return at
}

function unique(list) {
  const seen = new Set()
  for (const row of list) {
    requireCurrent(typeof row?.id === "string" && !seen.has(row.id))
    seen.add(row.id)
  }
}

export function machineRegistry({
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
}) {
  for (const row of view.workspaces) tree.assign(row, routes, navigation)
  sides.stage(view.workspaces, navigation)()
  const listed = new Set(view.workspaces.map((w) => w.id))
  const known = new Map(routes)
  let through = cursor(navigation)
  let revision = 0
  let unpublished = false
  let active
  const attention = sidebarAttention({
    info,
    routes,
    verifyTab,
    projectNavigation: project,
    focused: true,
    update: (path, body, verify) => transport.write("POST", path, body, verify, "attention"),
    refresh() {
      revision++
    }
  })
  attention.project(navigation, view.workspaces, routes, true)
  archives.stage(navigation, view.workspaces).apply()
  const notices = remoteNotices(info)
  notices.stage(navigation, view.workspaces, routes).register()

  function installProjects(listing, projects, next) {
    folders.clear()
    for (const [key, folder] of next) folders.set(key, folder)
    view.projects = projects
    settings.extend(listing, projects)
    settings.refresh()
    return updatePreferences?.(listing, projects)
  }

  async function prepare(select, snapshot) {
    const previous = revision
    await transport.ready()
    const listing = snapshot ?? (await transport.get("navigation"))
    const at = cursor(listing)
    requireCurrent(at >= through)
    for (const group of ["workspaces", "projects", "sessions", "panes", "checkouts"])
      unique(listing[group])
    const fresh = project(info, listing)
    const members = new Map()
    for (const [key, route] of fresh.routes) {
      const saved = known.get(key)
      requireCurrent(!saved || isDeepStrictEqual(saved, route))
      members.set(key, saved ?? route)
    }
    const visible = fresh.workspaces
    for (const row of visible) tree.assign(row, fresh.routes, listing)
    const install = terminal.stage(visible, listing, fresh.routes)
    const applySides = sides.stage(visible, listing)
    const applyNames = rename?.stage(visible, listing)
    const applyAttention = attention.stage(listing, visible, fresh.routes, members)
    requireCurrent(applyAttention)
    const events = notices.stage(listing, visible, members)
    const archived = archives.stage(listing, visible)
    const changed =
      unpublished ||
      archived.changed ||
      events.changed ||
      !isDeepStrictEqual(view.workspaces, visible)
    let projects, next
    if (select) {
      projects = connectedProjects(info, listing, transport.sandbox)
      next = launchProjects(projects, info.id, listing, transport.sandbox)
    }
    await transport.checkMachine()
    function apply() {
      transport.requireLive()
      requireCurrent(previous === revision)
      revision++
      through = at
      routes.clear()
      listed.clear()
      for (const [key, route] of members) {
        routes.set(key, route)
        known.set(key, route)
      }
      for (const row of visible) listed.add(row.id)
      install()
      applySides()
      applyNames?.()
      applyAttention()
      events.apply()
      archived.apply()
      view.workspaces = visible
      unpublished = !select && snapshot !== undefined
      if (select) installProjects(listing, projects, next)
    }
    return { visible: [...visible, ...archived.rows], changed, apply, publish: notices.publish }
  }
  return {
    prepare,
    async updateBase(id, base, apply) {
      const listing = await apply()
      transport.requireLive()
      const at = cursor(listing)
      requireCurrent(at >= through)
      const group = machineProjectGroups(info.id, listing).find((item) => item.choice.id === id)
      requireCurrent(group?.choice.git)
      const choices = group.members.filter((m) => m.git).map((m) => ({ id: m.id, git: true }))
      const next = launchProjects(choices, info.id, listing)
      requireCurrent(next.size === choices.length)
      for (const folder of next.values()) {
        requireCurrent(
          folder.repository?.remote === base.remote && folder.repository?.branch === base.branch
        )
      }
      for (const [key, folder] of next) {
        const prior = folders.get(key)
        if (
          prior?.repository &&
          isDeepStrictEqual(folder, { ...prior, repository: { ...prior.repository, ...base } })
        )
          folders.set(key, folder)
      }
      revision++
      through = at
    },
    checkProjects(listing) {
      requireCurrent(cursor(listing) >= through)
    },
    installProjects(listing, projects, next) {
      transport.requireLive()
      const at = cursor(listing)
      requireCurrent(at >= through)
      revision++
      through = at
      return installProjects(listing, projects, next)
    },
    attention: attention.change,
    listed,
    get destinations() {
      return view.workspaces
    },
    reconciled(listing) {
      const at = cursor(listing)
      requireCurrent(at >= through)
      through = at
      revision++
    },
    updateChat(workspace, id, title) {
      const row = view.workspaces.find((w) => w.id === workspace)
      const tab = row?.tabs.find((t) => t.id === id && (t.kind ?? "chat") === "chat")
      if (!tab) return
      if (title) tab.title = title
      else row.tabs = row.tabs.filter((t) => t !== tab)
    },
    order: (fresh) => fresh.workspaces,
    add(row, listing) {
      const route = routes.get(row.home.id)
      requireCurrent(route && !listed.has(row.id) && !known.has(route.id))
      through = Math.max(through, cursor(listing))
      revision++
      known.set(route.id, route)
      tree.assign(row, routes, listing)
      terminal.stage([row], listing, routes, true)()
      sides.register(row, listing)
      rename?.register(row, listing)
      archives.actions?.register(row, listing)
      attention.project(listing, [row], routes, true)
      notices.stage(listing, [row], routes).register()
      view.workspaces.unshift(row)
      listed.add(row.id)
    },
    addTabs(workspaceId, entries, listing) {
      const row = view.workspaces.find((w) => w.id === workspaceId)
      const at = cursor(listing)
      requireCurrent(row && at >= through && entries.length === 1)
      const [tab] = entries
      const route = routes.get(tab.id)
      requireCurrent(
        route?.workspaceId === workspaceId &&
          !known.has(tab.id) &&
          !row.tabs.some((p) => p.id === tab.id)
      )
      known.set(tab.id, route)
      through = at
      revision++
      row.tabs.push(tab)
      const added = [{ id: workspaceId, tabs: [tab] }]
      attention.project(listing, added, routes, true, true)
      notices.stage(listing, added, routes).register()
      if (row.tabs.length >= workspaceTabLimit) {
        row.new_terminal = false
        delete row.side_project
      }
    },
    terminalAdded(listing, workspace, tab) {
      const row = view.workspaces.find((w) => w.id === workspace.id)
      const at = cursor(listing)
      requireCurrent(
        row?.home &&
          row.home.id === workspace.home?.id &&
          at >= through &&
          !row.tabs.some((p) => p.id === tab.id)
      )
      through = at
      revision++
      row.tabs.push({ ...tab, terminal_access: true })
      row.new_terminal = workspace.tabs.length < workspaceTabLimit
      if (!row.new_terminal) delete row.side_project
    },
    bind(_, launcher) {
      active = launcher
    },
    get ticket() {
      return active.ticket
    }
  }
}

export function fleetSidebar(rooms, compatible, signal, clock = () => performance.now()) {
  let next = 0
  let pending
  let ready
  let due = 0

  function observe() {
    if (!rooms.size || pending || ready || clock() < due || signal.aborted) return
    const room = [...rooms.values()][next++ % rooms.size]
    due = clock() + 5000
    pending = room.client
      .prepare(false)
      .then(
        (change) => {
          if (change.changed) ready = { room, change }
        },
        () => {}
      )
      .finally(() => {
        pending = undefined
      })
  }

  function update(reply) {
    if (signal.aborted || !ready || !reply.ok || reply.waiting) return reply
    const { room, change } = ready
    try {
      if (rooms.get(room.key) !== room) throw new Error("Remote connection closed.")
      compatible(room.key, change.visible)
      const { symbol, upload_limit, launch } = room.client.snapshot()
      const page = {
        key: room.key,
        name: room.name,
        ...(room.sandbox && { sandbox_project: room.sandbox.remoteProjectId }),
        symbol,
        upload_limit,
        launch,
        workspaces: change.visible
      }
      const merged = { ...reply, machine_page: page }
      if (Buffer.byteLength(JSON.stringify(sidebarPacket(merged))) + 1 >= 1024 * 1024) {
        if (Buffer.byteLength(JSON.stringify(page)) < 990000) return reply
        ready = undefined
        return reply
      }
      change.apply()
      change.publish?.(merged)
      ready = undefined
      return merged
    } catch {
      ready = undefined
      return reply
    }
  }
  return (reply) => {
    const result = update(reply)
    observe()
    return result
  }
}
