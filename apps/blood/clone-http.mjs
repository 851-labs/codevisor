import { readJson } from "./worktree-http.mjs"

const jobId = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/
const errors = new Set([
  "auth_failed",
  "repo_not_found",
  "network",
  "disk_full",
  "invalid_url",
  "already_exists",
  "cancelled",
  "in_progress",
  "identity_missing"
])

export function cloneHttp(record, stop, checkMachine) {
  const base = "http://127.0.0.1:" + record.port + "/v1/"
  return cloneRequests((path, options) => fetch(base + path, options), stop.signal, checkMachine)
}

export function cloneRequests(send, signal, checkMachine) {
  async function verify() {
    signal.throwIfAborted()
    await checkMachine()
    signal.throwIfAborted()
  }

  async function exchange(method, id, body) {
    if (typeof id !== "string" || !jobId.test(id)) throw new Error("Invalid clone job")
    await verify()
    const url = "projects/from-git" + (method === "POST" ? "?background=1" : "/" + id)
    const request =
      method === "POST"
        ? { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
        : { method }
    const response = await send(url, {
      ...request,
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      redirect: "error"
    })
    const { status } = response
    if (method === "DELETE" && status === 204) {
      await verify()
      return true
    }
    const receipt = method === "GET" && status === 200
    const data = await readJson(response, receipt ? 1024 * 1024 : 64 * 1024)
    await verify()
    if (receipt || (method !== "DELETE" && status === 202)) return { status, body: data }
    const failure = new Error("No clone confirmation")
    if (!response.ok) {
      failure.status = status
      if (errors.has(data?.code)) failure.code = data.code
    }
    throw failure
  }

  return {
    async submit(body) {
      return (await exchange("POST", body.id, body)).body
    },
    poll: (id) => exchange("GET", id),
    cancel: (id) => exchange("DELETE", id)
  }
}
