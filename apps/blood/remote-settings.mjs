import { remoteHarnessStatus } from "./remote-harnesses.mjs"
import { remotePluginStatus } from "./remote-plugins.mjs"
import { remoteProjectStatus } from "./remote-project-settings.mjs"
import { remoteUpdateStatus } from "./remote-updates.mjs"
import { readJson } from "./worktree-http.mjs"

export function remoteSettingsStatus(section, method, path, content) {
  if (section === "projects") return remoteProjectStatus(method, path, content)
  if (section === "updates") return remoteUpdateStatus(method, path, content)
  if (section === "plugins") return remotePluginStatus(method, path, content)
  if (section === "harnesses") return remoteHarnessStatus(method, path, content)
  return undefined
}

async function result(response, status, limit) {
  if (response.status !== status) {
    await response.body?.cancel()
    throw Object.assign(new Error("Settings request failed."), { status: response.status })
  }
  if (status === 204) {
    const length = response.headers.get("content-length")
    if (response.body || response.headers.has("transfer-encoding") || (length && length !== "0"))
      throw new Error("Unexpected settings response.")
    return undefined
  }
  return readJson(response, limit, true)
}

export function settingsRequests(section, { ready, checkMachine, send, signal }) {
  async function request(method, path, value, status) {
    const body = JSON.stringify(value)
    if (
      ![200, 201, 202, 204].includes(status) ||
      remoteSettingsStatus(section, method, path, body) !== status
    )
      throw new Error("Invalid settings request.")
    await ready()
    await checkMachine()
    const timeout = method === "GET" && !path.endsWith("&refresh=1") ? 10000 : 30000
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeout)])
    const response = await send(path, { method, body, signal: deadline, settingsControl: section })
    const large =
      section === "harnesses" ||
      path === "harnesses/check-updates" ||
      path === "sync/harness-readiness" ||
      path === "harnesses?include=lifecycle"
    const limit = large ? 4 * 1024 * 1024 : 128 * 1024
    const receipt = await result(
      response,
      status,
      section === "plugins" || section === "projects" ? 16 * 1024 * 1024 : limit
    )
    await checkMachine()
    return receipt
  }
  return { get: (path) => request("GET", path, undefined, 200), write: request }
}
