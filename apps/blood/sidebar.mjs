import { sidebarAttention } from "./attention.mjs"
import { noticeSnapshot } from "./chat-notices.mjs"
import { pinPanel } from "./pin-panel.mjs"
import { sidebarPacket } from "./project-packets.mjs"
import { sectionPanel } from "./section-panel.mjs"
import { sharedSidebar } from "./shared-sidebar.mjs"
import { completeListing, publishArrivals } from "./sidebar-arrivals.mjs"
import { assignProjectGroups, sidebarGrouping, sidebarProperties } from "./sidebar-groups.mjs"
import { sidebarNotices } from "./sidebar-notices.mjs"
import { workspacePins } from "./workspace-pins.mjs"
import {
  paneSummary,
  projectNavigation,
  unique,
  workspaceGit,
  workspaceSessions
} from "./workspaces.mjs"
import { read as readLocal } from "./worktree-http.mjs"

export async function readSidebar(port, frame) {
  const visible =
    !frame || (!frame.settings && !frame.bots && (!frame["hide-sidebar"] || frame.palette))
  const [navigation, sections, preferences, roster] = await Promise.all([
    readLocal(port, "navigation"),
    readLocal(port, "sync/workspace-sections").catch(() => null),
    readLocal(port, "sync/client-preferences", 2 * 1024 * 1024).catch(() => null),
    visible
      ? readLocal(port, "machines", 256 * 1024, AbortSignal.timeout(500)).catch(() => null)
      : null
  ])
  return { navigation, sections, preferences, roster }
}

export function prepareSidebar(context, { preferences, roster, sections }, write) {
  const { repo, info, navigation, view } = context
  view.grouping = sidebarGrouping(info, preferences, roster)
  view.row_details = sidebarProperties(preferences)
  assignProjectGroups(view.workspaces, info, navigation, preferences, view.projects)
  const pins = pinPanel({ ...context, preferences, store: workspacePins(repo) })
  const groups = sectionPanel({ ...context, sections, pins })
  return sharedSidebar({ ...context, write }, { preferences, sections }, { pins, groups })
}

const route = "@sidebar"

function indexed(rows) {
  return new Map(unique(rows ?? []).map((row) => [row.id, row]))
}

function checkoutKey(checkouts, w, pane, session) {
  const id = pane?.checkoutId ?? session?.checkoutId ?? w.defaultCheckoutId
  if (!id) return ""
  const checkout = checkouts.get(id)
  if (
    !checkout?.createdAt ||
    checkout.retiredAt ||
    checkout.serverId !== w.serverId ||
    checkout.projectId !== w.projectId ||
    (session?.checkoutId && session.checkoutId !== id)
  )
    return undefined
  return [id, checkout.createdAt, checkout.path, checkout.worktreeId]
}

function retired(row) {
  return (
    row?.deletedAt != null || row?.retiredAt != null || row?.isArchived || row?.archivedAt != null
  )
}

function sidebarOwners(navigation, info, listed, panes, checkouts) {
  const projects = indexed(navigation.projects)
  function workspace(id) {
    const row = listed.get(id)
    const project = projects.get(row?.projectId)
    if (
      !row?.createdAt ||
      row.serverId !== info.id ||
      row.isArchived !== false ||
      row.archivedAt ||
      !project ||
      project.isBot
    )
      return undefined
    const root = checkoutKey(checkouts, row)
    if (root === undefined) return undefined
    return JSON.stringify([row.serverId, row.projectId, project.createdAt, row.createdAt, root])
  }
  function page(id, tab) {
    const row = listed.get(id)
    const pane = panes.get(tab.slice("browser:".length))
    if (!row || !pane?.createdAt || pane.paneType !== "browser" || pane.workspaceId !== id)
      return undefined
    const visible = paneSummary(pane, info.id)
    const root = checkoutKey(checkouts, row, pane)
    if (!visible || root === undefined) return undefined
    return JSON.stringify([pane.createdAt, visible.detail, root])
  }
  function notice(row, pane, session) {
    const project = projects.get(row.projectId)
    const id = pane.checkoutId ?? session?.checkoutId ?? row.defaultCheckoutId
    if ([project, row, pane, session, checkouts.get(id)].some(retired)) return undefined
    return noticeSnapshot(session)
  }
  return { workspace, page, notice }
}

export function sidebarResources(listing, info) {
  const panes = indexed(listing.panes)
  const owners = sidebarOwners(
    listing,
    info,
    indexed(listing.workspaces),
    panes,
    indexed(listing.checkouts)
  )
  return { ...owners, panes }
}

function browserChanges(listing, info, known, sidebar) {
  const current = sidebarResources(listing, info)
  const marks = new Map(sidebar.map((row) => [row.id, row]))
  for (const [id, old] of known) {
    const disabled = !old.browserOwner || old.browserOwner !== current.workspace(id)
    const removed = []
    if (!disabled) {
      for (const [tab, key] of old.browsers) {
        if (!key || key !== current.page(id, tab)) removed.push(tab)
      }
    }
    if (!disabled && !removed.length) continue
    const entry = marks.get(id) ?? { id, tabs: [] }
    if (disabled) entry.browser_disabled = true
    else entry.removed_browsers = removed
    if (!marks.has(id)) sidebar.push(entry)
  }
}

function identities(navigation, workspaces, routes, info) {
  const listed = indexed(navigation.workspaces)
  const panes = indexed(navigation.panes)
  const checkouts = indexed(navigation.checkouts)
  const owners = sidebarOwners(navigation, info, listed, panes, checkouts)
  const git = workspaceGit(info, navigation)
  const { mainChat, sessions } = workspaceSessions(navigation, info.id)
  const byId = new Map()
  for (const row of workspaces) {
    const w = listed.get(row.id)
    if (!w?.createdAt) continue
    const workspaceOwner = owners.workspace(row.id)
    const terminals = new Map()
    const browsers = new Map()
    const chats = new Map()
    const main = mainChat(w, row.home)
    for (const tab of row.home ? [row.home, ...row.tabs] : row.tabs) {
      if (tab.kind === "browser") {
        browsers.set(tab.id, owners.page(row.id, tab.id))
      } else if (tab.kind === "terminal") {
        const pane = panes.get(tab.id.slice("terminal:".length))
        const checkout = checkoutKey(checkouts, w, pane)
        if (pane?.createdAt && checkout !== undefined)
          terminals.set(
            tab.id,
            JSON.stringify([pane.createdAt, pane.resourceId, pane.resourceServerId, checkout])
          )
      } else if (!tab.kind || tab.kind === "chat") {
        const target = routes.get(tab.id)
        const pane = panes.get(target?.pane)
        const session = sessions.get(tab.id)
        const checkout = checkoutKey(checkouts, w, pane, session)
        if (target && pane?.createdAt && checkout !== undefined)
          chats.set(tab.id, {
            route: target,
            notice: owners.notice(w, pane, session),
            key: JSON.stringify([pane.createdAt, checkout, session?.cwd])
          })
      }
    }
    const root = main && !row.home ? checkoutKey(checkouts, w, null, main) : ""
    byId.set(row.id, {
      key: JSON.stringify([w.serverId, w.projectId, w.createdAt]),
      git: git.identity(w),
      main:
        root === undefined
          ? undefined
          : JSON.stringify([w.mainSessionId, main?.id, main?.createdAt, row.home?.id, root]),
      name: row.name,
      mainId: w.mainSessionId,
      hasChat: Boolean(main),
      tabs: new Set(
        row.tabs
          .filter((tab) => (tab.kind && tab.kind !== "chat") || routes.has(tab.id))
          .map((tab) => tab.id)
      ),
      browserOwner: workspaceOwner,
      noticeOwner: workspaceOwner,
      browsers,
      terminals,
      chats
    })
  }
  return byId
}

function cursor(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("Invalid event cursor")
  return value
}

export function watchSidebar({
  navigation,
  info,
  view,
  routes,
  verifyTab,
  registry,
  mirror,
  get,
  attentionPost,
  clock = Date.now
}) {
  let through = navigation.eventCursor
  let result
  let generation = 0
  let reload = false
  const notices = sidebarNotices()
  const known = identities(navigation, view.workspaces, routes, info)
  const attention = attentionPost
    ? sidebarAttention({
        info,
        routes,
        verifyTab,
        get,
        post: attentionPost,
        refresh,
        focused: view.connection === "interactive"
      })
    : undefined
  attention?.project(navigation, view.workspaces, routes, true)
  function register(row, listing) {
    const record = identities(listing, [row], routes, info).get(row.id)
    if (record) {
      const previous = known.get(row.id)
      if (previous?.key === record.key) {
        for (const id of previous.tabs) record.tabs.add(id)
        for (const [tab, key] of previous.browsers) record.browsers.set(tab, key)
        record.browserOwner = previous.browserOwner
      }
      known.set(row.id, record)
      attention?.project(listing, [row], routes, true)
    }
    refresh()
  }
  function remove(id) {
    known.delete(id)
    attention?.remove(id)
    refresh()
  }
  function refresh(renamed) {
    if (known.has(renamed)) known.get(renamed).name = undefined
    generation++
    result = undefined
    reload = true
  }
  function sameChat(expected, current) {
    if (
      !expected ||
      expected.key !== current?.key ||
      routes.get(expected.route.id) !== expected.route
    )
      return false
    try {
      verifyTab(expected.route, current.route)
      verifyTab(current.route, expected.route)
      return true
    } catch {
      return false
    }
  }
  function changes(listing, complete) {
    const fresh = projectNavigation(info, listing)
    const observed = identities(listing, fresh.workspaces, fresh.routes, info)
    attention?.project(listing, fresh.workspaces, fresh.routes)
    const sidebar = []
    const updates = new Map()
    for (const row of fresh.workspaces) {
      const old = known.get(row.id)
      const current = observed.get(row.id)
      if (!old || old.key !== current?.key) continue
      const tabs = []
      let workingTerminal = false
      for (const tab of row.tabs) {
        if (
          tab.kind === "terminal" &&
          tab.detail &&
          old.terminals.has(tab.id) &&
          current.terminals.get(tab.id) === old.terminals.get(tab.id)
        ) {
          tabs.push({ id: tab.id, detail: tab.detail })
          workingTerminal ||= tab.detail === "working"
        } else if (
          (tab.mark || tab.attention) &&
          sameChat(old.chats.get(tab.id), current.chats.get(tab.id))
        ) {
          tabs.push({
            id: tab.id,
            ...(tab.mark && { mark: tab.mark }),
            ...(tab.attention && { attention: tab.attention })
          })
        }
      }
      const entry = { id: row.id, tabs }
      if (old.git !== undefined && old.git === current.git) {
        if (row.branch) entry.branch = row.branch
        if (row.pull_request) entry.pull_request = row.pull_request
      }
      const matches =
        old.main &&
        old.main === current.main &&
        (row.home
          ? sameChat(old.chats.get(row.home.id), current.chats.get(row.home.id))
          : current.hasChat || row.status !== "working" || workingTerminal)
      if (matches) {
        entry.status = row.status
        entry.mark = row.mark
        entry.working_since_ms = row.working_since_ms
        entry.home = row.home?.mark
        if (row.home?.attention) entry.attention = row.home.attention
      }
      if (old.name !== current.name && old.mainId === current.mainId) {
        entry.name = current.name
        if (matches && row.home && current.mainId === row.home.id)
          entry.main_session_id = row.home.id
      }
      if (hasDetails(entry)) sidebar.push(entry)
      if (!old.noticeOwner || old.noticeOwner !== current.noticeOwner) continue
      for (const [chat, next] of current.chats) {
        if (chat === row.home?.id && !matches) continue
        const previous = old.chats.get(chat)
        if (sameChat(previous, next)) updates.set(previous, next)
      }
    }
    if (view.browser_access && complete) browserChanges(listing, info, known, sidebar)
    if (complete) notices.update(known, updates)
    const reply = { sidebar }
    if (registry && !complete) reload = true
    else if (registry) {
      const plan = registry.prepare({ listing, fresh, observed, known, sameChat })
      reload = publishArrivals(reply, plan)
      if (plan.additions.length) {
        const records = identities(listing, plan.additions, routes, info)
        for (const [id, record] of records) known.set(id, record)
      }
      const arrivals = [...plan.additions]
      for (const [id, tabs] of plan.tabs) {
        const old = known.get(id)
        const next = observed.get(id)
        for (const tab of tabs) {
          old.chats.set(tab.id, next.chats.get(tab.id))
          old.tabs.add(tab.id)
        }
        arrivals.push({ id, tabs })
      }
      if (arrivals.length) attention?.project(listing, arrivals, routes, true, true)
    }
    return reply
  }
  async function read(revision, observe) {
    const latest = cursor((await get("events/cursor")).cursor)
    if (latest < through) throw new Error("Event cursor moved backwards")
    const unchanged = latest === through && !reload && !notices.pending && !mirror?.ready(clock())
    if (unchanged && !observe) return { unchanged: true, through }
    const listing = await get("navigation")
    if (cursor(listing.eventCursor) < latest) throw new Error("Stale navigation")
    if (revision !== generation) return undefined
    let activity
    if (observe) activity = await observe(listing).catch(() => undefined)
    if (unchanged && listing.eventCursor === through) return { unchanged, through, activity }
    let placement
    if (mirror?.active()) placement = await mirror.observe(clock()).catch(() => undefined)
    return { listing, through: listing.eventCursor, activity, placement }
  }
  function poll(watch) {
    if (!result) {
      const revision = generation
      result = { route, ok: true, waiting: true }
      read(revision, watch?.()).then(
        (reply) => {
          if (revision !== generation) return
          result = { route, ok: true, ...reply, observed_ms: clock() }
        },
        () => {
          if (revision !== generation) return
          reload = true
          result = { route, ok: false }
        }
      )
    }
    if (result.waiting) return result
    const { listing, activity, placement, ...reply } = result
    result = undefined
    if (!reply.ok) return reply
    try {
      reload = false
      const complete = completeListing(listing)
      if (listing) Object.assign(reply, changes(listing, complete))
      placement?.(listing, reply)
      for (const row of reply.sidebar ?? []) {
        if (row.name) known.get(row.id).name = row.name
      }
      through = reply.through
      const extra = activity?.()
      if (complete) notices.publish(reply)
      if (extra) {
        const update = { ...reply, ...extra }
        if (Buffer.byteLength(JSON.stringify(sidebarPacket(update))) + 1 < 2 ** 20) return update
      }
      return reply
    } catch {
      reload = true
      return { route, ok: false }
    }
  }
  return { poll, register, remove, refresh, attention: attention?.change }
}

function hasDetails(entry) {
  return (
    entry.tabs.length > 0 ||
    entry.attention ||
    entry.status ||
    entry.mark ||
    entry.home ||
    entry.name ||
    entry.branch ||
    entry.pull_request
  )
}
