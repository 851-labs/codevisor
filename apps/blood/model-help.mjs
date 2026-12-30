import { publicSource } from "./conversation-visibility.mjs"
import { harness } from "./settings-harness-catalog.mjs"
import { unique } from "./workspaces.mjs"

export function modelHelp(capabilities, catalog) {
  if (!publicSource(capabilities) || !Array.isArray(capabilities.harnesses)) return []
  const ready = new Set(catalog.map((item) => item.id))
  const rows = capabilities.harnesses.map((row) => ({ id: row?.harness?.id, row }))
  const help = []
  for (const { id, row } of unique(rows)) {
    if (ready.has(id) || !publicSource(row) || !publicSource(row.harness)) continue
    const source = row.harness
    if (source.blocked || source.disabled || !Array.isArray(row.configOptions)) continue
    if (source.auth != null && !publicSource(source.auth)) continue
    let item
    try {
      item = harness(source)
    } catch {
      continue
    }
    if (!item.supported || !item.ready || !item.wanted) continue
    let reason
    if (item.enabled) {
      if (row.inspectionFailed !== true) continue
      reason = "inspection"
    } else {
      if (source.desiredEnabled !== true || row.configOptions.length > 0) continue
      reason = pending(source.auth?.state)
    }
    help.push({ id, name: item.name, reason })
  }
  return help
}

function pending(state) {
  switch (state) {
    case "checking":
      return "checking"
    case "unauthenticated":
    case "expired":
      return "sign-in"
    default:
      return "unavailable"
  }
}
