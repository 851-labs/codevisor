import { randomUUID } from "node:crypto"

import { timestamp } from "./records.mjs"
import { sandboxHost } from "./sandbox-machines.mjs"
import { sandboxOffers } from "./sandbox-offers.mjs"
import { profileRequest, launchRequest } from "./sandbox-request.mjs"

const setup = new Set(["creating", "bootstrapping", "syncing", "cloning"])
const ended = new Set(["failed", "archived", "destroying"])
function ensure(ok) {
  if (!ok) throw new Error("Sandbox setup changed.")
}

function createdFor(job, row) {
  const { body, provider, owner, accountId, started } = job
  return (
    row?.id === body.id &&
    row.provider === provider &&
    row.projectId === body.projectId &&
    row.repoUrl === body.repoUrl &&
    row.projectName === body.projectName &&
    row.profileId === body.profileId &&
    row.accountId === accountId &&
    row.createdOn === owner &&
    row.agent === undefined &&
    row.agentId === undefined &&
    timestamp(row.createdAt) &&
    (!started || row.createdAt === started)
  )
}

function createRequest({ folder, profile, harness }) {
  return {
    id: randomUUID(),
    profileId: profile.id,
    projectId: folder.project || randomUUID(),
    projectName: folder.name,
    ...(folder.repoUrl !== undefined && { repoUrl: folder.repoUrl }),
    ...(harness && { harnessId: harness })
  }
}

function records(listing, id) {
  ensure(Array.isArray(listing) && listing.length <= 2048)
  return listing.filter((row) => typeof row?.id === "string" && row.id.toLowerCase() === id)
}

export function sandboxLauncher({ info, cloud, keys, verifyLocal, get, write, signal, ready }) {
  const offered = sandboxOffers({ info, cloud, keys, get, verifyLocal })
  let job,
    busy = false

  function state(status) {
    if (ended.has(status)) {
      job = undefined
      return { sandbox_status: "failed" }
    }
    return { sandbox_status: status, sandbox_ticket: job.key }
  }

  async function inspect() {
    const current = job
    await verifyLocal()
    ensure((await keys.account()) === current.user)
    const matches = records(await get("sandboxes"), current.body.id)
    if (!matches.length) return state("unknown")
    ensure(matches.length === 1)
    const [item] = matches
    ensure(createdFor(current, item))
    current.started = item.createdAt
    if (ended.has(item.state) || setup.has(item.state)) return state(item.state)
    ensure(item.state === "ready")
    const candidate = await ready(item)
    if (!candidate?.online) return state("connecting")
    ensure(current === job && current.user === (await keys.account()))
    job = undefined
    return { sandbox_status: "ready", machine_choices: [candidate] }
  }

  async function begin(key) {
    ensure(!job && typeof write === "function")
    const row = offered.take(key)
    const { provider, accountId } = row.profile
    const owner = sandboxHost(provider) === "cloud" ? "codevisor-cloud" : info.id
    const body = Object.freeze(createRequest(row))
    let submitted = false
    try {
      const receipt = await write(
        "POST",
        "sandboxes",
        body,
        async () => {
          await offered.verify(row)
          if (!row.folder.project)
            ensure(!records((await get("navigation")).projects, body.projectId).length)
          ensure(!records(await get("sandboxes"), body.id).length)
          await verifyLocal()
          signal.throwIfAborted()
          ensure(!job && !submitted)
          job = { key: randomUUID(), user: row.user, provider, accountId, owner, body }
          submitted = true
        },
        "sandbox"
      )
      ensure(submitted && createdFor(job, receipt))
      job.started = receipt.createdAt
      if (ended.has(receipt.state) || setup.has(receipt.state)) return state(receipt.state)
    } catch (error) {
      if (!submitted) throw error
      if ([400, 401, 403, 404, 422].includes(error.status)) return state("failed")
    }
    return inspect().catch((error) => {
      if (signal.aborted || !job) throw error
      return state("unknown")
    })
  }

  async function open(route) {
    if (busy || typeof write !== "function") return { route, ok: false }
    busy = true
    try {
      signal.throwIfAborted()
      const request = profileRequest.exec(route)
      if (request) {
        if (job) return { route, ok: true, ...(await inspect()) }
        const [, project, harness] = request
        const choices = await offered.inspect(project, harness)
        return { route, ok: true, sandbox_status: "profiles", machine_choices: choices }
      }
      const match = launchRequest.exec(route)
      ensure(match)
      const [, action, key] = match
      if (action === "start") {
        const result = await begin(key)
        return { route, ok: true, ...result }
      }
      ensure(job && job.key === key)
      return { route, ok: true, ...(await inspect()) }
    } catch {
      if (
        job &&
        !signal.aborted &&
        (route === "@sandbox-check:" + job.key || route.startsWith("@sandbox-profiles:"))
      )
        return { route, ok: true, ...state("unknown") }
      return { route, ok: false }
    } finally {
      busy = false
    }
  }

  return {
    open,
    clear: offered.clear,
    get pending() {
      return job?.key
    }
  }
}
