import { inSavedOrder } from "./section-order.mjs"

function newer(a, b) {
  if (a.wallMs !== b.wallMs) return a.wallMs > b.wallMs
  if (a.counter !== b.counter) return a.counter > b.counter
  return (a.deviceId ?? "") > (b.deviceId ?? "")
}

function latest(document) {
  const records = new Map()
  if (document?.namespace !== "workspace-sections" || !Array.isArray(document.entries))
    return records
  for (const item of document.entries) {
    if (typeof item?.key !== "string" || !/^(?:section|member):[a-z0-9_-]{1,128}$/i.test(item.key))
      continue
    const stamp = item.timestamp
    if (
      !Number.isSafeInteger(stamp?.wallMs) ||
      !Number.isSafeInteger(stamp.counter) ||
      stamp.counter < 0
    )
      continue
    const key = item.key.toLowerCase()
    const prev = records.get(key)
    if (!prev || newer(stamp, prev.timestamp)) records.set(key, item)
  }
  return records
}

function section(title, position) {
  const name = typeof title === "string" ? title.trim() : ""
  if (!name || name.length > 128 || /[\p{Cc}\p{Cs}]/u.test(name)) return undefined
  if (typeof position !== "string" || !/^[0-9a-f]{1,256}$/.test(position)) return undefined
  return { name, position, rows: [] }
}

function applySections(groups, preferences) {
  if (!preferences) return
  for (const key of preferences.removed) groups.delete(key)
  for (const { key, title } of preferences.titles) {
    const group = groups.get(key)
    if (group) group.name = title
  }
  for (const { key, title } of preferences.created) {
    if (!groups.has(key)) groups.set(key, { name: title, rows: [] })
  }
}

function ordered(groups, preferences) {
  const sorted = Array.from(groups).toSorted(([a, left], [b, right]) => {
    if (!left.position || !right.position) return Number(!!right.position) - Number(!!left.position)
    if (left.position === right.position) return a.localeCompare(b)
    return left.position < right.position ? -1 : 1
  })
  return inSavedOrder(sorted, preferences?.order, ([key]) => key)
}

export function workspaceSections(workspaces, document, preferences, keys) {
  const records = latest(document)
  const groups = new Map()
  for (const [key, item] of records) {
    if (!key.startsWith("section:") || item.deleted) continue
    const group = section(item.value?.name, item.value?.position)
    if (group) groups.set(key, group)
  }
  applySections(groups, preferences)
  const members = new Map(preferences?.members.map((item) => [item.key, item.section]))
  const rest = []
  for (const workspace of workspaces) {
    const membership = records.get("member:" + workspace.id.toLowerCase())
    const id = membership?.deleted ? null : membership?.value?.section
    const inherited = typeof id === "string" ? "section:" + id.toLowerCase() : "list"
    const group = groups.get(members.get(keys?.get(workspace.id)) ?? inherited)
    const rows = group?.rows ?? rest
    rows.push(workspace)
  }
  const sorted = ordered(groups, preferences)
  const orders = Map.groupBy(preferences?.workspaceOrder ?? [], (item) => item.section)
  const sections = []
  const result = []
  for (const [key, group] of [...sorted, ["list", { name: "Workspaces", rows: rest }]]) {
    if (key !== "list" && (group.rows.length || sections.length < 128)) {
      sections.push({ key, title: group.name })
    }
    const order = orders.get(key)?.map((item) => item.key)
    const rows = inSavedOrder(group.rows, order, (row) => keys?.get(row.id))
    for (const [index, w] of rows.entries()) {
      result.push(
        index === 0 ? { ...w, section: key, heading: group.name } : { ...w, section: key }
      )
    }
  }
  return { workspaces: result, sections }
}

export function groupedWorkspaces(workspaces, document) {
  return workspaceSections(workspaces, document).workspaces
}
