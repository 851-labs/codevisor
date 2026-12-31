import { validId } from "./records.mjs"

const request =
  /^@plugin-(list|create|open|check|close|reopen):([a-zA-Z0-9_-]{1,128})(?::(dark|light))?$/

export function pluginRoute(route) {
  if (typeof route !== "string") return undefined
  const match = request.exec(route)
  if (!match || (match[1] === "open") !== Boolean(match[3])) return undefined
  return { action: match[1], id: match[2], theme: match[3] }
}

export function pluginPart(text) {
  if (
    typeof text !== "string" ||
    !text ||
    text === "." ||
    text === ".." ||
    Buffer.byteLength(text) > 512 ||
    /[\p{Cc}\p{Cs}]/u.test(text)
  )
    throw new Error("Invalid plugin identifier")
  return encodeURIComponent(text)
}

export function pluginPath({ plugin, paneType, view }) {
  return view
    ? "plugins/apps/" + pluginPart(view) + "/token"
    : "plugins/" + pluginPart(plugin) + "/panes/" + pluginPart(paneType) + "/token"
}

export function launchUrl(response, port, view, theme, now = Date.now()) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !["light", "dark"].includes(theme))
    return undefined
  const path = response?.url
  const expiration = response?.expiresAt
  if (typeof path !== "string" || path.length > 8192 || typeof expiration !== "string")
    return undefined
  const until = Date.parse(expiration)
  if (!Number.isFinite(until) || until <= now || until > now + 660000) return undefined
  const prefix = view ? "/v1/plugins/apps/" + pluginPart(view) + "?token=" : "/v1/plugins/panes/"
  if (!path.startsWith(prefix) || (!view && !path.endsWith("/"))) return undefined
  const token = path.slice(prefix.length, view ? undefined : -1)
  if (!/^[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+$/.test(token)) return undefined
  const query = new URLSearchParams({
    theme,
    platform: "desktop",
    displayMode: "fullscreen",
    modes: "fullscreen"
  })
  if (view) {
    const locale = Intl.DateTimeFormat().resolvedOptions().locale
    if (locale) query.set("locale", locale)
  }
  return "http://127.0.0.1:" + port + path + (view ? "&" : "?") + query
}

export function pluginMutation(method, path, body) {
  if (method !== "POST") throw new Error("Invalid plugin operation")
  if (/^workspaces\/[\w-]{1,128}\/panes\/[\w-]{1,128}\/close$/.test(path) && body === undefined)
    return { status: 200, payload: {} }
  const launch = /^plugins\/(?:apps\/([^/?#]+)|([^/?#]+)\/panes\/([^/?#]+))\/token$/.exec(path)
  if (launch) {
    const parts = launch[1] ? [launch[1]] : launch.slice(2)
    if (
      parts.every((part) => pluginPart(decodeURIComponent(part)) === part) &&
      validId(body?.workspaceId) &&
      ["light", "dark"].includes(body.themeMode) &&
      Object.keys(body).length === 2
    )
      return { status: 200 }
  }
  throw new Error("Invalid plugin request")
}
