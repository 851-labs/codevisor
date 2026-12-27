import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { checkoutIdentity, plainPrompt } from "./delivery.mjs"
import { resolveConfiguration } from "./launch-config.mjs"
import { localFolder, verifyProject } from "./launch-project.mjs"
import { verifyOpening, verifyWorkspace, workspaceBody } from "./launch-workspace.mjs"
import { validId } from "./records.mjs"

function offered(request, catalog) {
  if (
    !Array.isArray(catalog) ||
    !validId(request.harness) ||
    !plainPrompt(request.text) ||
    typeof request.model !== "string" ||
    typeof request.effort !== "string" ||
    !(request.project === "" || validId(request.project))
  )
    return false
  const matches = catalog.filter((p) => p.id === request.harness)
  return (
    matches.length === 1 &&
    matches[0].models.some((m) => m.id === request.model) &&
    (!request.effort || matches[0].efforts.some((e) => e.id === request.effort))
  )
}

function requestKey(request) {
  const { ticket, project, harness, model, effort, text } = request
  return { ticket, project, harness, model, effort, text }
}

export class Launcher {
  #api
  #current
  #last
  #ticket = randomUUID()

  constructor(api) {
    this.#api = api
  }

  get ticket() {
    return this.#ticket
  }

  async start(request) {
    const rejected = { route: "@launch", ok: false }
    if (typeof request?.retry !== "boolean" || !validId(request.ticket)) return rejected
    const key = requestKey(request)
    if (isDeepStrictEqual(key, this.#last?.key)) return this.#last.reply
    if (key.ticket !== this.#ticket) return rejected
    if (this.#current) {
      if (this.#current.busy || !request.retry || !isDeepStrictEqual(key, this.#current.key))
        return rejected
    } else {
      if (!offered(request, this.#api.catalog()))
        return this.#finish(key, { delivery: "blocked", reason: "model" })
      this.#current = {
        key,
        project: key.project || randomUUID(),
        workspace: randomUUID(),
        session: randomUUID()
      }
    }
    const attempt = this.#current
    attempt.busy = true
    try {
      const result = await this.#prepare(attempt)
      return this.#finish(key, result)
    } catch {
      const reason = attempt.stage
      if (!attempt.creating) return this.#finish(key, { delivery: "blocked", reason })
      return { route: "@launch", ok: true, ticket: key.ticket, delivery: "unknown", reason }
    } finally {
      attempt.busy = false
    }
  }

  #finish(key, result) {
    this.#current = undefined
    this.#ticket = randomUUID()
    const reply = { route: "@launch", ok: true, ticket: key.ticket, next: this.#ticket, ...result }
    this.#last = { key, reply }
    return reply
  }

  async #prepare(attempt) {
    const { server, get, post, projects, register, delivery } = this.#api
    const { key, workspace, session, project } = attempt
    if (!attempt.plan) {
      attempt.stage = "project"
      let folder = projects.get(project)
      if (!key.project) {
        attempt.creating = true
        const created = await post("projects/scratch", { id: project })
        attempt.creating = false
        folder = localFolder([created], server, project, true)
      }
      if (!folder) throw new Error("Project unavailable")
      const plan = { ...folder, server, workspace, session, harness: key.harness, text: key.text }
      plan.identity = checkoutIdentity(folder.path)
      verifyProject(plan, await get("projects"))
      attempt.stage = "model"
      const settings = await resolveConfiguration(get, plan.path, key)
      attempt.plan = Object.freeze({ ...plan, ...settings })
    }
    const plan = attempt.plan
    if (!attempt.created) {
      attempt.stage = "project"
      verifyProject(plan, await get("projects"))
      attempt.stage = "workspace"
      const body = workspaceBody(plan)
      attempt.creating = true
      const response = await post("workspaces", body)
      verifyWorkspace(plan, response)
      attempt.created = true
    }
    attempt.stage = "open"
    const listing = await get("navigation")
    verifyProject(plan, listing.projects)
    const opened = register(plan, listing)
    const status = await delivery.opening(
      opened.route,
      key.ticket,
      key.text,
      plan.identity,
      (navigation, page, queue) => {
        verifyProject(plan, navigation.projects)
        verifyOpening(plan, navigation, page, queue)
      }
    )
    return { workspace: opened.workspace, before: opened.before, delivery: status }
  }
}
