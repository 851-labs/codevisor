import { validId } from "./records.mjs"
import { readJson } from "./worktree-http.mjs"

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

export function updateRequests({ ready, checkMachine, send, signal }) {
  async function request(method, path, value, status) {
    const body = JSON.stringify(value)
    if (![200, 202].includes(status) || remoteUpdateStatus(method, path, body) !== status)
      throw new Error("Invalid update request.")
    await ready()
    await checkMachine()
    const deadline = AbortSignal.any([
      signal,
      AbortSignal.timeout(method === "GET" && !path.endsWith("&refresh=1") ? 10000 : 30000)
    ])
    const response = await send(path, { method, body, signal: deadline, updateControl: true })
    if (response.status !== status) {
      await response.body?.cancel()
      throw new Error("Update request failed.")
    }
    const result = await readJson(
      response,
      path === "harnesses/check-updates" ||
        path === "sync/harness-readiness" ||
        path === "harnesses?include=lifecycle"
        ? 4 * 1024 * 1024
        : 128 * 1024,
      true
    )
    await checkMachine()
    return result
  }
  return {
    get: (path) => request("GET", path, undefined, 200),
    write: request
  }
}
