import { isDeepStrictEqual } from "node:util"

import { publicSource } from "./conversation-visibility.mjs"
import { hasHiddenTag, isMessageUuid } from "./quote-tags.mjs"
import { validId } from "./records.mjs"
import { visible } from "./settings-plugin-details.mjs"

const auth = new Set(["none", "fields", "oauth2", "mcpOAuth"])
const requestKeys = new Set([
  "plugin",
  "catalogId",
  "serverId",
  "name",
  "publisher",
  "description",
  "reason",
  "auth",
  "capabilities",
  "machine"
])
const kinds = ["tools", "events", "skills", "panes", "ingress"]

function label(text, limit) {
  if (
    typeof text !== "string" ||
    !text.isWellFormed() ||
    /[<>]|[\p{Bidi_Control}]/u.test(text) ||
    hasHiddenTag(text)
  )
    return ""
  return visible(text, limit)
}

export function validSetupTarget(value, machine) {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 4) return false
  const { server, catalog, title } = value
  return (
    validId(machine) &&
    value.machine === machine &&
    !!title &&
    label(title, 120) === title &&
    !!(server || catalog) &&
    typeof server === "string" &&
    typeof catalog === "string" &&
    (server === "" ||
      (server.length <= 200 &&
        /^[\w.-]+(?:\/[\w.-]+)?$/u.test(server) &&
        !server.split("/").some((part) => part === "." || part === ".."))) &&
    (catalog === "" ||
      (catalog.length <= 200 &&
        /^[a-zA-Z0-9][a-zA-Z0-9.-]*\/[\w.-]+$/u.test(catalog) &&
        ![".", ".."].includes(catalog.split("/")[1])))
  )
}

function project(setup, machine) {
  if (!publicSource(setup) || Object.keys(setup).length !== 3) return undefined
  const { id, state, request } = setup
  if (
    typeof id !== "string" ||
    !id.startsWith("plugin-setup:") ||
    !isMessageUuid(id.slice(13)) ||
    (state !== "pending" && state !== "connected") ||
    !publicSource(request) ||
    !Object.keys(request).every((key) => requestKeys.has(key))
  )
    return undefined
  const { plugin, name, serverId: server = "", catalogId: catalog = "", capabilities } = request
  const title = label(name, 120)
  const target = { machine, server, catalog, title }
  if (
    plugin !== (server || catalog) ||
    !validSetupTarget(target, machine) ||
    title !== name ||
    !publicSource(request.machine) ||
    request.machine.id !== machine ||
    !auth.has(request.auth) ||
    !publicSource(capabilities) ||
    !kinds.every((kind) => Array.isArray(capabilities[kind]))
  )
    return undefined
  const description = label(request.description, 320)
  const end = description.indexOf(". ")
  const summary =
    (end < 0 ? description : description.slice(0, end + 1)) || label(request.reason, 320)
  return state === "connected"
    ? { id, title, summary, connected: true }
    : { id, title, summary, target }
}

export function pluginSetupRows(page, session, machine) {
  const result = new Map()
  if (!validId(session) || !validId(machine) || !publicSource(page) || !Array.isArray(page.items))
    return result
  const ids = new Set()
  const duplicate = new Set()
  const candidates = []
  for (let index = Math.max(0, page.items.length - 32); index < page.items.length; index++) {
    const item = page.items[index]
    const entries = item?.pluginSetups
    if (!Array.isArray(entries) || !entries.length || entries.length > 32) continue
    for (const entry of entries) {
      if (ids.has(entry?.id)) duplicate.add(entry?.id)
      ids.add(entry?.id)
    }
    const mirror = page.conversation?.[index]
    if (
      item.sessionId !== session ||
      !validId(item.id) ||
      item.role !== "assistant" ||
      typeof item.isGenerating !== "boolean" ||
      !publicSource(item, "assistant") ||
      (mirror?.pluginSetups !== undefined && !isDeepStrictEqual(mirror.pluginSetups, entries))
    )
      continue
    candidates.push(item)
  }
  let left = 16
  for (const item of candidates.toReversed()) {
    if (!left) break
    const cards = []
    for (const entry of item.pluginSetups) {
      if (duplicate.has(entry?.id)) continue
      const card = project(entry, machine)
      if (card) cards.push(card)
      if (cards.length === left) break
    }
    if (cards.length) result.set(item, cards)
    left -= cards.length
  }
  return result
}
