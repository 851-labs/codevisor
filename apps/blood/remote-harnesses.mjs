import { builtInHarness, canSwitchHarness } from "./built-in-harness.mjs"
import { validId } from "./records.mjs"
import { remoteUpdateStatus } from "./remote-updates.mjs"
import { localProfile } from "./settings-account-roster.mjs"

const installers = new Set(["brew", "npm", "curl", "uv"])

function payload(content) {
  if (typeof content !== "string" || content.length > 2048) return undefined
  try {
    const body = JSON.parse(content)
    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      JSON.stringify(body) !== content ||
      Object.keys(body).length !== 1
    )
      return undefined
    return body
  } catch {
    return undefined
  }
}

function label(content) {
  const value = payload(content)?.label
  return (
    typeof value === "string" &&
    value.length <= 120 &&
    value === value.trim() &&
    /^[\p{L}\p{N}][\p{L}\p{M}\p{N} _.,'’()+&–—-]*$/u.test(value.normalize("NFKC"))
  )
}

export function remoteHarnessStatus(method, path, content) {
  if (typeof path !== "string" || path.length > 512) return undefined
  if (method === "GET" && content === undefined) {
    if (
      [
        "info",
        "harnesses?include=lifecycle",
        "harnesses/codex/bundled-app",
        "harnesses/pi/providers"
      ].includes(path)
    )
      return 200
    const match = /^harnesses\/([a-z0-9-]+)\/accounts$/.exec(path)
    if (match && builtInHarness(match[1])) return 200
    const providers = /^harnesses\/opencode\/accounts\/([^/]+)\/providers$/.exec(path)
    if (providers && validId(providers[1])) return 200
    return undefined
  }
  if (path === "harnesses/check-updates") {
    if (!remoteUpdateStatus(method, path, content)) return undefined
    return JSON.parse(content).harnessIds.every(builtInHarness) ? 200 : undefined
  }
  if (method === "POST" && path === "harnesses/rescan" && content === "{}") return 200
  const parts = path.split("/")
  const [root, id, operation, account, action] = parts
  if (root !== "harnesses" || !builtInHarness(id)) return undefined
  if (parts.length === 2 && method === "PATCH" && typeof payload(content)?.enabled === "boolean")
    return 200
  if (parts.length === 3 && method === "POST") {
    if (operation === "install" && installers.has(payload(content)?.methodId)) return 202
    if (operation === "update" && content === "{}") return 202
    if (operation === "accounts" && id === "opencode" && label(content)) return 201
  }
  if (path === "harnesses/codex/bundled-app/update" && method === "POST" && content === "{}")
    return 202
  if (operation !== "accounts" || !validId(account)) return undefined
  if (
    parts.length === 5 &&
    canSwitchHarness(id) &&
    action === "activate" &&
    method === "POST" &&
    content === "{}"
  )
    return 200
  if (parts.length === 4 && id === "opencode" && localProfile(account)) {
    if (method === "PATCH" && label(content)) return 200
    if (method === "DELETE" && content === undefined) return 204
  }
  return undefined
}
