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

export function groupedWorkspaces(workspaces, document) {
  const records = latest(document)
  function current(key) {
    const item = records.get(key)
    return item && !item.deleted ? item.value : undefined
  }
  const groups = new Map()
  const rest = []
  for (const workspace of workspaces) {
    const membership = current("member:" + workspace.id.toLowerCase())
    const id = typeof membership?.section === "string" ? membership.section.toLowerCase() : ""
    const entry = current("section:" + id)
    const name = typeof entry?.name === "string" ? entry.name.trim() : ""
    if (
      !name ||
      name.length > 128 ||
      /\p{Cc}/u.test(name) ||
      typeof entry.position !== "string" ||
      !/^[0-9a-f]{1,256}$/.test(entry.position)
    ) {
      rest.push(workspace)
      continue
    }
    if (!groups.has(id)) groups.set(id, { id, name, position: entry.position, rows: [] })
    groups.get(id).rows.push(workspace)
  }
  const sorted = Array.from(groups.values()).toSorted((a, b) => {
    if (a.position === b.position) return a.id.localeCompare(b.id)
    return a.position < b.position ? -1 : 1
  })
  const result = []
  for (const group of [...sorted, { name: "Workspaces", rows: rest }]) {
    const section = group.id ? `section:${group.id}` : "list"
    for (const [index, w] of group.rows.entries()) {
      result.push(index === 0 ? { ...w, section, heading: group.name } : { ...w, section })
    }
  }
  return result
}
