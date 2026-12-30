import { hash, randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { publicSource } from "./conversation-visibility.mjs"
import { linkEntry } from "./gallery.mjs"
import { hasHiddenTag } from "./quote-tags.mjs"
import { timestamp, validId } from "./records.mjs"
import { projectNavigation, unique } from "./workspaces.mjs"

const links = /^links:(tree:\d{1,4})$/
const action =
  /^@(link-target|links-more):([a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12})$/
const maximum = 2048

export function workspaceLinkRoute(line) {
  return typeof line === "string" && (links.test(line) || action.test(line))
}

export function workspaceLinks({ info, navigation, routes, inspector }, get) {
  let sheet

  async function page(list, cursor) {
    if (list !== sheet) throw new Error("Links closed")
    const before = await snapshot(list)
    const query = cursor ? "&before=" + cursor : ""
    const path = "workspaces/" + list.owner.workspace + "/links?limit=60" + query
    const data = await get(path)
    const after = await snapshot(list)
    if (!publicRow(data) || !Array.isArray(data.links)) throw new Error("Unknown links")
    const rows = []
    for (const item of data.links) {
      const row = checkedLink(item, before, after)
      if (row) rows.push(row)
    }
    return { rows, count: data.links.length, next: data.nextBefore }
  }

  async function snapshot(list) {
    const nav = await get("navigation")
    if (
      list !== sheet ||
      nav.deleted !== undefined ||
      !Number.isSafeInteger(nav.eventCursor) ||
      nav.eventCursor < list.cursor ||
      !publicRow(nav) ||
      !local(info, nav)
    )
      throw new Error("Stale links")
    const fresh = projectNavigation(info, nav)
    for (const scope of [fresh.routes, routes]) {
      if (!isDeepStrictEqual(inspector.owner(list.root, scope), list.owner))
        throw new Error("Workspace changed")
    }
    const { workspace, project } = list.owner
    const current = unique(nav.workspaces).find((row) => row.id === workspace)
    if (
      !publicRow(current) ||
      !local(info, current) ||
      current.projectId !== project ||
      current.isArchived
    )
      throw new Error("Workspace unavailable")
    list.cursor = nav.eventCursor
    const sessions = new Map()
    for (const row of unique(nav.sessions)) {
      if (
        row.workspaceId !== workspace ||
        row.projectId !== project ||
        !local(info, row) ||
        row.isArchived
      )
        continue
      const { origin: _origin, ...rest } = row
      if (publicRow(rest) && timestamp(row.createdAt)) sessions.set(row.id, row.createdAt)
    }
    return sessions
  }

  async function read(route, list, cursor) {
    const data = await page(list, cursor)
    const entries = []
    let overflow = false
    for (const row of data.rows) {
      const address = hash("sha256", row.href)
      if (list.seen.has(address)) continue
      if (list.seen.size >= maximum) break
      if (entries.length === 240) {
        overflow = true
        break
      }
      list.seen.add(address)
      const id = randomUUID()
      list.keys.set(id, { cursor, key: row.key })
      entries.push({ ...row.entry, id: "workspace-link:" + id, link_token: id })
    }
    const valid =
      typeof data.next === "string" &&
      /^[\w-]{1,2048}$/.test(data.next) &&
      !list.cursors.has(data.next) &&
      list.cursors.size < maximum
    if (overflow) list.next = { id: randomUUID(), cursor }
    else if (valid && list.seen.size < maximum) {
      list.cursors.add(data.next)
      list.next = { id: randomUUID(), cursor: data.next }
    }
    return {
      route,
      ok: true,
      entries,
      links_next: list.next?.id,
      truncated:
        data.count !== data.rows.length ||
        Boolean(data.next && !list.next) ||
        list.seen.size >= maximum
    }
  }

  return async function open(route) {
    const denied = { route, ok: false }
    try {
      const root = links.exec(route)?.[1]
      if (root) {
        const owner = inspector.owner(root, routes)
        if (!validId(owner.workspace) || owner.server !== info.id) return denied
        sheet = {
          root,
          owner,
          cursor: sheet?.cursor ?? navigation.eventCursor,
          seen: new Set(),
          keys: new Map(),
          cursors: new Set()
        }
        return await read(route, sheet, "")
      }
      const request = action.exec(route)
      if (!request || !sheet) return denied
      const [, name, id] = request
      const current = sheet
      if (name === "links-more") {
        const next = current.next
        if (!next || next.id !== id || next.pending) return denied
        next.pending = true
        current.next = undefined
        try {
          return await read(route, current, next.cursor)
        } catch {
          next.pending = false
          current.next = next
          return denied
        }
      }
      const target = current.keys.get(id)
      if (!target) return denied
      const data = await page(current, target.cursor)
      const matches = data.rows.filter((row) => row.key === target.key)
      if (current !== sheet || matches.length !== 1) return denied
      return { route, ok: true, link_address: matches[0].href }
    } catch {
      return denied
    }
  }
}

function local(info, row) {
  return (
    (row.serverId === undefined || row.serverId === info.id) &&
    (row.machineId === undefined || row.machineId === info.machineId)
  )
}

function publicRow(row) {
  return (
    publicSource(row) &&
    ![row, row.meta, row._meta, row.metadata].some(
      (r) =>
        r?.redacted ||
        r?.isRedacted ||
        r?.sensitive ||
        r?.isSensitive ||
        r?.stale ||
        r?.isStale ||
        r?.confidential ||
        r?.isConfidential
    )
  )
}

function checkedLink(item, before, after) {
  if (
    !publicRow(item) ||
    !timestamp(item.createdAt) ||
    !validId(item.sessionId) ||
    typeof item.itemId !== "string" ||
    !item.itemId ||
    item.itemId.length > 512 ||
    /[\p{Cc}\p{Cf}]/u.test(item.itemId)
  )
    return undefined
  const created = before.get(item.sessionId)
  if (!created || created !== after.get(item.sessionId)) return undefined
  const entry = linkEntry(item)
  if (
    !entry ||
    hasHiddenTag(entry.title) ||
    !/^https?:\/\/[^/?#@\s]+(?:[/?#]|$)/i.test(item.url) ||
    /[\p{Cc}\p{Cf}\\]/u.test(item.url) ||
    !item.url.isWellFormed()
  )
    return undefined
  const href = new URL(item.url).href
  if (href.length > 8192 || entry.detail.length > 512) return undefined
  const key = hash(
    "sha256",
    JSON.stringify([item.sessionId, created, item.itemId, item.createdAt, entry.title, href])
  )
  return { key, entry, href }
}
