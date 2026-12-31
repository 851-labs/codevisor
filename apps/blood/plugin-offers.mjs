import { identifier } from "./question-fields.mjs"
import { timestamp, validId } from "./records.mjs"

const prefix = "plugin:"
const maxPartBytes = 512
const maxTitle = 180
const resourcePrefix = "ui://"
const builtins = new Map([
  ["browser", "browserUse"],
  ["computer", "computerUse"],
  ["codevisor", "codevisor"]
])
const credential =
  /\b(?:bearer|basic)\s+\S|-----BEGIN\b|(?:token|pass(?:word|wd|phrase)|secret|credential|(?:api|access|private|auth|ssh|signing)[_ -]?key|authorization|cookie)["']?\s*[:=]/i
const sensitive =
  /(?:^|[^a-z\d])(?:gh[pousr]_|github_pat_|glpat-|sk[-_]|rk_live_|whsec_|xox[abprs]-|npm_|pypi-|AKIA|ASIA|AIza|eyJ[\w-]+\.)[\w-]+/i
const link =
  /[/\\@]|\b(?:www\.|(?:https?|file|data|javascript|mailto|codevisor|ui):)|%[a-f\d]{2}|[\p{L}\d]\.\p{L}{2,}\b/iu
const privateId = /\b(?:[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}|[\da-f]{32,})\b/i

export function pluginSummary(pane, serverId) {
  if (!pluginIdentity(pane, serverId)) return undefined
  const title = label(pane.title) || "Plugin"
  return { id: prefix + pane.id, kind: "plugin", title }
}

export function pluginIdentity(pane, serverId) {
  if (!localId(pane?.id) || !identifier(serverId)) return undefined
  if (pane.resourceServerId != null && pane.resourceServerId !== serverId) return undefined
  const { providerId, paneType } = pane
  if (providerId === "plugin-app") return appIdentity(pane)
  if (typeof providerId !== "string" || !providerId.startsWith(prefix)) return undefined
  if (pane.resourceKind != null || pane.resourceId != null) return undefined

  const plugin = providerId.slice(prefix.length)
  if (!part(plugin) || !part(paneType)) return undefined
  return { plugin, paneType, view: "" }
}

export function pluginOffers(list) {
  return installations(list).flatMap((server) => offers(server))
}

export function pluginOpening(list, identity) {
  if (!part(identity?.plugin) || !part(identity.paneType)) return undefined
  const { plugin, paneType, view } = identity
  const [server] = installations(list, plugin)
  if (!server) return undefined

  const { name, kind, catalogId, createdAt, enabled } = server
  const snapshot = { plugin, name, kind, catalogId, createdAt, enabled, paneType, view }
  if (view !== "") {
    if (paneType !== "app" || !localId(view)) return undefined
    return snapshot
  }

  const [offer] = offers(server, paneType)
  if (!offer) return undefined
  return { ...snapshot, title: offer.title, resourceUri: offer.resourceUri }
}

function appIdentity({ paneType, resourceKind, resourceId, metadata }) {
  if (paneType !== "app" || resourceKind !== "app-view" || !localId(resourceId)) return undefined
  if (typeof metadata !== "string") return undefined
  let app
  try {
    app = JSON.parse(metadata)
  } catch {
    return undefined
  }
  if (app?.viewId !== resourceId || !part(app.serverId)) return undefined
  if (app.machineId != null && !identifier(app.machineId)) return undefined
  if (!identifier(app.serverName) || !identifier(app.toolName) || !resource(app.resourceUri))
    return undefined
  return { plugin: app.serverId, paneType, view: resourceId }
}

function unique(items, field, target) {
  if (!Array.isArray(items)) return []
  const entries = new Map()
  for (const item of items) {
    const id = item?.[field]
    if (target !== undefined && id !== target) continue
    if (!part(id)) continue
    entries.set(id, entries.has(id) ? undefined : item)
  }
  return [...entries.values()].filter(Boolean)
}

function installations(list, plugin) {
  return unique(list, "id", plugin).filter((server) => {
    if (server.enabled !== true || !timestamp(server.createdAt)) return false
    if (!label(server.name) || server.kind !== (builtins.get(server.id) ?? "managed")) return false
    if (server.catalogId === undefined) return true
    return identifier(server.catalogId) && server.catalogId.split("/").every(key)
  })
}

function offers(server, paneType) {
  const result = []
  for (const pane of unique(server.capabilities?.panes, "type", paneType)) {
    const { type, title, resourceUri } = pane
    if (!label(title) || !resource(resourceUri)) continue
    result.push({ plugin: server.id, paneType: type, title, resourceUri })
  }
  return result
}

function secret(value) {
  return credential.test(value) || sensitive.test(value)
}

function label(value) {
  if (!identifier(value) || value.length > maxTitle) return undefined
  const normalized = value.normalize("NFKC")
  if (secret(normalized) || link.test(normalized) || privateId.test(normalized)) return undefined
  return value
}

function localId(value) {
  return validId(value) && !secret(value)
}

function part(value) {
  if (!identifier(value) || Buffer.byteLength(value) > maxPartBytes) return false
  const normalized = value.normalize("NFKC")
  if (secret(normalized) || /[:@\\<>=|]|%[a-f\d]{2}/i.test(normalized)) return false
  return normalized.split("/").every((segment) => segment && segment !== "." && segment !== "..")
}

function key(value) {
  return identifier(value) && /^[\w-]+(?:\.[\w-]+)*$/.test(value) && !secret(value)
}

function resource(value) {
  if (!identifier(value) || !value.startsWith(resourcePrefix)) return false
  return value.slice(resourcePrefix.length).split("/").every(key)
}
