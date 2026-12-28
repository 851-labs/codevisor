import { randomUUID } from "node:crypto"

import { cloneInput } from "./clone-input.mjs"

export function cloneJob({ get, submit, poll, cancel, confirm }) {
  let state
  let busy = false

  async function exclusive(operation) {
    if (busy) return { phase: "checking", reason: "busy" }
    if (state?.kind === "finished") return state.result

    busy = true
    try {
      return await operation()
    } finally {
      busy = false
    }
  }

  function update(kind, attempt, result) {
    state = { kind, attempt, result: Object.freeze(result) }
    return state.result
  }

  function finish(result) {
    return update("finished", undefined, result)
  }

  async function start(raw) {
    if (state) return state.result
    let input
    try {
      input = cloneInput(raw)
    } catch {
      return { phase: "failed", reason: "invalid_url" }
    }

    const baseline = await readNavigation()
    if (!baseline) return { phase: "failed", reason: "unavailable" }

    const id = randomUUID()
    const attempt = { baseline, id, url: input.url }
    update("unknown", attempt, { phase: "checking" })
    try {
      const response = await submit({ id, ...input })
      if (response?.cloneId !== id) return state.result
      return update("running", attempt, { phase: "running" })
    } catch (error) {
      return failure(error)
    }
  }

  async function readNavigation() {
    try {
      const snapshot = await get("navigation")
      return record(snapshot) ? snapshot : undefined
    } catch {
      return undefined
    }
  }

  function failure(error) {
    const { status, code } = error ?? {}
    const allowed = failures.get(status)
    if (!allowed) return uncertain()
    if (status === 422 && code === "cancelled") return finish({ phase: "cancelled" })
    const reason = allowed.has(code) ? code : "clone_failed"
    return finish({ phase: "failed", reason })
  }

  function uncertain() {
    const kind = state.kind === "cancelling" ? "cancelling" : "unknown"
    return update(kind, state.attempt, { phase: "checking" })
  }

  async function check() {
    if (!state) return { phase: "failed", reason: "inactive" }
    if (state.kind === "confirming") return verify(state.attempt)

    const { attempt } = state
    let response
    try {
      response = await poll(attempt.id)
    } catch (error) {
      return failure(error)
    }

    const { status, body } = response ?? {}
    if (status === 200 && projectReceipt(body)) return verify({ ...attempt, receipt: body })
    if (status !== 202 || body?.cloneId !== attempt.id) return uncertain()

    const phase = state.kind === "cancelling" ? "cancelling" : "running"
    const progress = safeProgress(body.progress)
    return update(phase, attempt, progress ? { phase, progress } : { phase })
  }

  async function verify(attempt) {
    update("confirming", attempt, { phase: "checking", reason: "unconfirmed" })
    const navigation = await readNavigation()
    if (!navigation) return state.result
    try {
      const page = await confirm({ ...attempt, navigation })
      if (!record(page)) return state.result
      return finish({ phase: "complete", project_page: page })
    } catch {
      return state.result
    }
  }

  async function stop() {
    if (state?.kind === "unknown") {
      const current = await check()
      if (current.phase !== "running") return current
    }
    if (state?.kind !== "running") return check()

    const { attempt } = state
    try {
      if ((await cancel(attempt.id)) === true)
        update("cancelling", attempt, { phase: "cancelling" })
    } catch {
      return check()
    }
    return check()
  }

  return {
    start: (raw) => exclusive(() => start(raw)),
    check: () => exclusive(check),
    stop: () => exclusive(stop)
  }
}

const failures = new Map([
  [400, new Set(["invalid_url"])],
  [409, new Set(["already_exists", "in_progress"])],
  [422, new Set(["auth_failed", "repo_not_found", "network", "disk_full", "invalid_url"])]
])

const stages = new Set(["connecting", "counting", "receiving", "resolving", "checkout", "copying"])

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function projectReceipt(body) {
  return record(body) && typeof body.id === "string" && body.id.length > 0
}

function safeProgress(value) {
  if (!stages.has(value?.stage)) return undefined
  const progress = { stage: value.stage }
  for (const key of ["percent", "completed", "total", "bytes", "bytesPerSecond"]) {
    const count = value[key]
    if (!Number.isSafeInteger(count) || count < 0) continue
    if (key === "percent" && count > 100) continue
    progress[key] = count
  }
  return Object.freeze(progress)
}
