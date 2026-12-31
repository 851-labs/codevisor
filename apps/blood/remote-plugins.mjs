import { pluginPayload } from "./plugin-install-fields.mjs"
import { identifier } from "./question-fields.mjs"
import { catalogReadKind } from "./settings-plugin-catalog.mjs"

const reads = new Set([
  "info",
  "mcps",
  "sync/mcp-overlays",
  "browser-use",
  "machines",
  "plugins/events/subscriptions"
])
const fixed = new Set(["codevisor", "browser", "computer"])

function component(value) {
  try {
    const id = decodeURIComponent(value)
    return (
      id !== "." &&
      id !== ".." &&
      identifier(id) &&
      encodeURIComponent(id) === value &&
      !id.includes("\\") &&
      !id.split("/").some((segment) => segment === "." || segment === "..")
    )
  } catch {
    return false
  }
}

function install(path, content) {
  if (!path.endsWith("/install") || typeof content !== "string" || content.length > 131072)
    return undefined
  const catalog = path.slice(0, -"/install".length)
  if (!catalog.startsWith("plugins/catalog/") || catalogReadKind(catalog) !== "catalog")
    return undefined
  try {
    const body = JSON.parse(content)
    if (!pluginPayload(body?.values) || JSON.stringify({ values: body.values }) !== content)
      return undefined
    return 200
  } catch {
    return undefined
  }
}

export function remotePluginStatus(method, path, content) {
  if (typeof path !== "string" || path.length > 8192) return undefined
  const [root, id, action, child, ...extra] = path.split("/")
  if (extra.length) return undefined
  const mcp = root === "mcps" && component(id)
  const accounts = root === "plugins" && component(id) && action === "accounts"
  if (method === "GET" && content === undefined) {
    if (reads.has(path) || catalogReadKind(path)) return 200
    if (child !== undefined) return undefined
    if (accounts || (mcp && ["machine-state", "tools"].includes(action))) return 200
    return undefined
  }
  if (method === "DELETE" && content === undefined) {
    if (mcp && action === undefined && !fixed.has(id)) return 204
    if (
      (accounts || (root === "plugins" && id === "events" && action === "subscriptions")) &&
      component(child)
    )
      return 200
    return undefined
  }
  if (method === "POST") {
    if (
      mcp &&
      !fixed.has(id) &&
      action === "oauth-disconnect" &&
      child === undefined &&
      content === undefined
    )
      return 200
    return install(path, content)
  }
  if (!mcp || id === "codevisor" || child !== undefined) return undefined
  if (content !== '{"enabled":false}' && (id === "computer" || content !== '{"enabled":true}'))
    return undefined
  if (method === "PATCH" && action === undefined) return 200
  if (method === "PUT" && action === "machine-state") return 200
  return undefined
}
