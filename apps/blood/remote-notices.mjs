import { hash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { noticeRegressed } from "./chat-notices.mjs"
import { relayProfile } from "./remote-checkout.mjs"
import { sidebarNotices } from "./sidebar-notices.mjs"
import { sidebarResources } from "./sidebar.mjs"
import { unique } from "./workspaces.mjs"

function ownerKey(profile, route) {
  const identity = [
    profile,
    route.workspaceId,
    route.workspaceCreated,
    route.projectId,
    route.id,
    route.createdAt,
    route.pane,
    route.paneCreated,
    route.checkout,
    route.checkoutCreated
  ]
  return "peer:" + hash("sha256", JSON.stringify(identity))
}

export function remoteNotices(info) {
  const profile = relayProfile(info)
  const queue = sidebarNotices()
  const active = new Map()

  function stage(listing, rows, routes) {
    const resources = sidebarResources(listing, info)
    const workspaces = new Map(unique(listing.workspaces).map((w) => [w.id, w]))
    const sessions = new Map(unique(listing.sessions).map((s) => [s.id, s]))
    const claimed = new Map()
    const updates = new Map()
    let changed = queue.pending
    function offer(row, tab) {
      if (!profile || !tab?.attention) return
      const route = routes.get(tab.id)
      if (!route || route.workspaceId !== row.id) return
      const pane = resources.panes.get(route.pane)
      const session = sessions.get(route.id)
      const workspace = workspaces.get(row.id)
      if (!pane || !session || !workspace) return
      const notice = resources.notice(workspace, pane, session)
      if (!notice) return
      const owner = active.get(route) ?? {
        route: { workspaceId: row.id, id: ownerKey(profile, route) }
      }
      tab.notice_key = owner.route.id
      claimed.set(route, owner)
      updates.set(owner, { notice })
      if (
        !owner.notice ||
        (!noticeRegressed(owner.notice, notice) && !isDeepStrictEqual(owner.notice, notice))
      )
        changed = true
    }
    for (const row of rows) {
      offer(row, row.home)
      for (const tab of row.tabs) offer(row, tab)
    }
    return {
      changed: changed || claimed.size !== active.size,
      apply() {
        active.clear()
        for (const [route, owner] of claimed) active.set(route, owner)
        queue.reconcile(updates)
      },
      register() {
        for (const [route, owner] of claimed) {
          if (active.has(route)) continue
          owner.notice = updates.get(owner).notice
          active.set(route, owner)
        }
      }
    }
  }
  return { stage, publish: queue.publish }
}
