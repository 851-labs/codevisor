import { validId } from "./records.mjs"

const statuses = new Set([
  "health",
  "sync/harness-readiness",
  "updates/run",
  "restart/drain",
  "harnesses?include=lifecycle"
])
const channels = new Set(["stable", "alpha"])

export function remoteUpdateStatus(method, path, content) {
  if (typeof path !== "string") return undefined
  if (
    method === "GET" &&
    content === undefined &&
    (statuses.has(path) || /^update\?channel=(stable|alpha)(?:&refresh=1)?$/.test(path))
  )
    return 200
  if (method === "DELETE" && path === "updates/run" && content === undefined) return 200
  if (method !== "POST" || typeof content !== "string" || content.length > 65536) return undefined
  const check = path === "harnesses/check-updates"
  if (!check && path !== "updates/run") return undefined
  let body
  try {
    body = JSON.parse(content)
  } catch {
    return undefined
  }
  if (
    !Array.isArray(body?.harnessIds) ||
    body.harnessIds.length > 256 ||
    JSON.stringify(body) !== content
  )
    return undefined
  const seen = new Set()
  for (const id of body.harnessIds) {
    if (!validId(id) || seen.has(id.toLowerCase())) return undefined
    seen.add(id.toLowerCase())
  }
  const channel = body.serverChannel
  if (channel !== undefined && (check || !channels.has(channel))) return undefined
  if (!seen.size && !channel) return undefined
  if (Object.keys(body).some((key) => key !== "serverChannel" && key !== "harnessIds"))
    return undefined
  return check ? 200 : 202
}
