import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { pathId } from "./settings-plugin-details.mjs"

function connected(plugin) {
  return plugin.connectionState === "connected"
}

function validPort(port) {
  return Number.isSafeInteger(port) && port > 0 && port <= 65535
}

export function httpOrigin(server) {
  if (server.transport !== "http" || typeof server.url !== "string") return undefined
  const url = URL.parse(server.url)
  if (!url || url.username || url.password || url.hash || url.origin.length > 320) return undefined
  if (url.protocol === "https:") return url.origin
  if (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
    return url.origin
  return undefined
}

function approved({ blockedPublishers }, plugin) {
  try {
    const publishers = blockedPublishers()
    if (!Array.isArray(publishers)) return false
    const name = plugin.identity.catalogId?.split("/")[0].toLowerCase()
    const host = new URL(plugin.origin).hostname
    return publishers.every(
      (publisher) =>
        typeof publisher === "string" &&
        /^[a-zA-Z0-9][a-zA-Z0-9.-]{0,199}$/.test(publisher) &&
        publisher.toLowerCase() !== name &&
        publisher.toLowerCase() !== host
    )
  } catch {
    return false
  }
}

function available(plugin) {
  return (
    plugin?.kind === "managed" &&
    plugin.transport === "http" &&
    plugin.oauth &&
    plugin.enabled &&
    plugin.hiddenHere === false &&
    plugin.origin &&
    pathId(plugin.id)
  )
}

function samePlugin(context, target, plugin) {
  return (
    available(plugin) &&
    plugin.connection === target.connection &&
    plugin.origin === target.origin &&
    plugin.catalogVersion === target.catalogVersion &&
    isDeepStrictEqual(target.identity, plugin.identity) &&
    approved(context, plugin)
  )
}

function validResponse(result, port) {
  if (typeof result?.authorizationUrl !== "string") return false
  const link = URL.parse(result.authorizationUrl)
  if (!link || link.username || link.password) return false
  if (link.protocol === "https:") return true
  return link.href === "http://127.0.0.1:" + port + "/v1/mcps/oauth/complete"
}

export function pluginSignIn(context, plugin, { verify, reopen }) {
  const { port, write, inventory } = context
  if (
    !validPort(port) ||
    typeof write !== "function" ||
    !available(plugin) ||
    !approved(context, plugin)
  )
    return undefined
  if (!["needsAuthorization", "expired", "disconnected", "error"].includes(plugin.connectionState))
    return undefined
  const title = "Sign in to " + plugin.title
  const issue = (note) => ({ title, groups: [], note, back: reopen })
  const unavailable = () =>
    issue("This plugin changed. Check the current settings before signing in again.")
  async function snapshot() {
    const { plugins, byCatalogId } = await inventory()
    const next = plugins.find((item) => item.id === plugin.id)
    if (!samePlugin(context, plugin, next)) return undefined
    const catalog = plugin.identity.catalogId
    if (catalog !== undefined && byCatalogId.get(catalog) !== next) return undefined
    return next
  }

  let used = false
  async function change() {
    if (used) throw new Error("Sign-in already requested")
    used = true
    try {
      await verify()
      if (!approved(context, plugin)) return unavailable()
    } catch {
      return unavailable()
    }
    const ticket = randomUUID()
    const path = "mcps/" + pathId(plugin.id) + "/oauth-start?ticket=" + ticket
    const result = await write("POST", path, undefined, 201)
    if (!validResponse(result, port)) return issue("Couldn’t open the provider’s sign-in page.")
    const after = await snapshot()
    if (!after) return unavailable()
    if (connected(after)) return reopen()

    const expires = performance.now() + 180000
    async function status() {
      const next = await snapshot()
      if (!next) return unavailable()
      if (connected(next)) return reopen()
      if (performance.now() >= expires || ["error", "unavailable"].includes(next.connectionState))
        return issue("Sign-in hasn’t completed. Return to the plugin to check its connection.")
      return undefined
    }
    return {
      title,
      groups: [
        {
          title: "Waiting for sign-in",
          note: "Finish signing in with your browser, then return to Codevisor. This page updates automatically.",
          rows: []
        }
      ],
      back: reopen,
      observe: status,
      handoff: { port, ticket }
    }
  }

  return {
    title: "Sign In…",
    pluginLogin: true,
    confirm:
      "Use your browser to sign in to " +
      plugin.title +
      " at " +
      plugin.origin +
      "? Your Codevisor server will manage the connection.",
    change
  }
}
