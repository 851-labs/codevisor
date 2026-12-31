import { publicSource } from "./conversation-visibility.mjs"
import { matchingBuilds } from "./ios-builds.mjs"
import { hasHiddenTag } from "./quote-tags.mjs"

function label(value) {
  if (typeof value !== "string" || value.length > 256 || /\p{Cc}/u.test(value)) return ""
  if (hasHiddenTag(value)) return ""
  return value.trim().toWellFormed()
}

export function pluginLabels(item) {
  if (item.role !== "assistant" || !Array.isArray(item.apps)) return []
  const result = []
  for (const app of item.apps.slice(0, 16)) {
    if (!publicSource(app, "assistant")) continue
    const view = label(app?.viewId)
    const provider = label(app?.serverId)
    const title = label(app?.serverName)
    if (!view || !provider || !title || !/^ui:\/\/\S/.test(label(app?.resourceUri))) continue
    if (app?.machineId != null && !label(app.machineId)) continue
    if (result.some((entry) => entry.view === view)) continue
    result.push({ view, title, tool: label(app.toolName) })
  }
  return result
}

export function transcriptCards(options, page, index) {
  const builds = matchingBuilds(options.builds, page, index)
  const setups = options.setups?.get(page.items[index])
  if (builds || setups) return { ...(builds && { builds }), ...(setups && { setups }) }
  return undefined
}
