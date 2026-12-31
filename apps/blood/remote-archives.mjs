import { hash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { archiveViews, readArchive } from "./archives.mjs"
import { archiveActions } from "./remote-archive-change.mjs"
import { relayProfile } from "./remote-checkout.mjs"

function ensure(condition) {
  if (!condition) throw new Error("Archive unavailable")
}

export function connectedArchives(transport, info, routesById, prepare) {
  const actions = archiveActions(transport, info, routesById, prepare)
  const owner = relayProfile(info)
  let current = new Map()
  let workspaces = []
  function stage(listing, active) {
    const next = []
    const routes = new Map()
    if (owner && !transport.sandbox) {
      const archived = archiveViews(info, listing)
      const sources = new Map(listing.workspaces.map((item) => [item.id, item]))
      let space = Math.min(384 * 1024, 900000 - Buffer.byteLength(JSON.stringify(active)))
      for (const row of archived.workspaces) {
        const source = sources.get(row.id)
        const keys = [
          owner,
          row.id,
          source.createdAt,
          source.archivedAt,
          source.projectId,
          source.mainSessionId
        ]
        space -= Buffer.byteLength(JSON.stringify(row)) + 96
        if (space < 0) break
        for (const tab of [row.home, ...row.tabs]) {
          if (!tab) continue
          const expected = archived.routes.get(tab.id)
          ensure(expected?.workspaceId === row.id && !routes.has(tab.id))
          keys.push(expected.key)
          routes.set(tab.id, expected)
        }
        next.push({ ...row, archive_stamp: hash("sha256", JSON.stringify(keys)) })
      }
    }
    const enable = actions?.stage(listing, active, next)
    const changed =
      !isDeepStrictEqual(workspaces, next) ||
      [...routes].some(([id, r]) => current.get(id)?.key !== r.key)
    return {
      changed,
      rows: next,
      apply() {
        enable?.()
        current = routes
        workspaces = next
      }
    }
  }

  async function open(route) {
    const expected = current.get(route)
    ensure(expected && owner && !transport.sandbox)
    await transport.checkMachine()
    const result = await readArchive(expected, info, transport.get)
    const listing = await transport.get("navigation")
    const still = archiveViews(info, listing).routes.get(route)
    await transport.checkMachine()
    ensure(
      owner === relayProfile(info) &&
        current.get(route) === expected &&
        still?.key === expected.key &&
        still.cursor >= expected.cursor
    )
    return result
  }
  return {
    open,
    stage,
    actions,
    get rows() {
      return workspaces
    }
  }
}
