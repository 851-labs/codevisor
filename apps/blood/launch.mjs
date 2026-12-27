import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { checkoutIdentity } from "./delivery.mjs"
import { resolveConfiguration } from "./launch-config.mjs"
import { localFolder, verifyProject } from "./launch-project.mjs"
import {
  inspectWorkspace,
  verifyOpening,
  verifyWorkspace,
  workspaceBody
} from "./launch-workspace.mjs"
import { promptInput, requireFiles } from "./prompt-input.mjs"
import { validId } from "./records.mjs"

function offered(request, catalog) {
  if (
    !Array.isArray(catalog) ||
    !validId(request.harness) ||
    !request.prompt ||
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
  const { ticket, project, harness, model, effort } = request
  return { ticket, project, harness, model, effort, prompt: promptInput(request) }
}

class WorkspaceConflict extends Error {}

function openingIdentity({ workspace, pane, session }) {
  return {
    workspaceCreated: workspace.createdAt,
    handle: workspace.handle,
    sessionCreated: session.createdAt,
    checkout: session.checkoutId,
    account: session.harnessAccountId,
    resourceServer: pane.resourceServerId
  }
}

function reconcileWorkspace(attempt, listing) {
  const { plan, creation } = attempt
  const current = inspectNavigation(plan, listing, creation)
  if (!creation) {
    if (current.kind !== "absent") throw new WorkspaceConflict("Launch identifiers in use")
    return current
  }

  const newCheckout = !creation.checkout && current.kind === "existing"
  if (!newCheckout && !isDeepStrictEqual(creation.checkout, current.checkout))
    throw new WorkspaceConflict("Project checkout changed")
  if (current.kind === "absent") {
    if (creation.kind !== "pending") throw new WorkspaceConflict("Opening disappeared")
    return current
  }

  const found = openingIdentity(current.chat)
  if (creation.kind === "confirmed") {
    if (!isDeepStrictEqual(creation.identity, found)) throw new WorkspaceConflict("Opening changed")
  } else if (plan.account !== found.account) {
    throw new WorkspaceConflict("Cannot confirm the launch account")
  }
  attempt.creation = { ...creation, kind: "confirmed", checkout: current.checkout, identity: found }
  return current
}

function inspectNavigation(plan, listing, creation) {
  let current
  try {
    current = inspectWorkspace(plan, listing, creation?.cursor)
    if (current.kind !== "unknown") verifyProject(plan, listing.projects)
  } catch (cause) {
    throw new WorkspaceConflict("Cannot identify the original chat", { cause })
  }

  if (creation && Number.isSafeInteger(listing?.eventCursor))
    creation.cursor = Math.max(creation.cursor, listing.eventCursor)
  const observed = current.kind === "existing" || current.observed === true
  const expectCommit = creation && (observed || creation.kind !== "pending")
  const stale = expectCommit && listing?.eventCursor === creation.before
  if (current.kind === "unknown" || stale) {
    if (observed && creation?.kind === "pending") creation.kind = "observed"
    throw new Error("Incomplete or stale navigation")
  }
  return current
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
      if (request.retry) return rejected
      if (!offered(key, this.#api.catalog()))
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
    } catch (error) {
      const reason = attempt.stage
      const uncertain = attempt.awaitingScratch || attempt.creation
      if (!uncertain || error instanceof WorkspaceConflict)
        return this.#finish(key, { delivery: "blocked", reason })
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

  #checkFiles(attempt) {
    attempt.stage = "files"
    requireFiles(this.#api.files, attempt.key.prompt.files)
  }

  async #prepare(attempt) {
    attempt.plan ??= await this.#plan(attempt)
    const listing = await this.#workspace(attempt)
    return this.#open(attempt, listing)
  }

  async #plan(attempt) {
    const { server, get, post, projects } = this.#api
    const { key, workspace, session, project } = attempt
    this.#checkFiles(attempt)
    attempt.stage = "project"
    let folder = projects.get(project)
    if (!key.project) {
      attempt.awaitingScratch = true
      const created = await post("projects/scratch", { id: project })
      attempt.awaitingScratch = false
      folder = localFolder([created], server, project, true)
    }
    if (!folder) throw new Error("Project unavailable")
    const plan = { ...folder, server, workspace, session, harness: key.harness, ...key.prompt }
    plan.identity = checkoutIdentity(folder.path)
    verifyProject(plan, await get("projects"))
    attempt.stage = "model"
    const settings = await resolveConfiguration(get, plan.path, key)
    return Object.freeze({ ...plan, ...settings })
  }

  async #workspace(attempt) {
    const { get } = this.#api
    const { plan, creation } = attempt
    if (creation && creation.kind !== "confirmed") {
      attempt.stage = "workspace"
      reconcileWorkspace(attempt, await get("navigation"))
    }

    attempt.stage = "project"
    verifyProject(plan, await get("projects"))
    attempt.stage = "workspace"
    const listing = await get("navigation")
    const current = reconcileWorkspace(attempt, listing)
    this.#checkFiles(attempt)
    if (current.kind === "existing") return listing
    return this.#createWorkspace(attempt, listing.eventCursor, current.checkout)
  }

  async #createWorkspace(attempt, before, checkout) {
    const { get, post } = this.#api
    const { plan } = attempt
    attempt.stage = "workspace"
    const body = workspaceBody(plan)
    attempt.creation = { kind: "pending", before, cursor: before, checkout }
    const response = await post("workspaces", body)
    try {
      verifyWorkspace(plan, response)
    } catch (cause) {
      throw new WorkspaceConflict("Unexpected workspace creation response", { cause })
    }
    attempt.creation = {
      ...attempt.creation,
      kind: "confirmed",
      identity: openingIdentity(response)
    }

    attempt.stage = "open"
    const fresh = await get("navigation")
    reconcileWorkspace(attempt, fresh)
    return fresh
  }

  async #open(attempt, listing) {
    const { register, delivery } = this.#api
    const { key, plan, creation } = attempt
    attempt.stage = "open"
    const opened = register(plan, listing)
    const status = await delivery.opening(
      opened.route,
      key.ticket,
      key.prompt.text,
      plan.identity,
      (navigation, page, queue) => {
        verifyProject(plan, navigation.projects)
        verifyOpening(plan, navigation, page, queue, creation.cursor)
        creation.cursor = navigation.eventCursor
        if (page.session.harnessAccountId !== creation.identity.account)
          throw new Error("Opening account changed")
      },
      key.prompt.files
    )
    return { workspace: opened.workspace, before: opened.before, delivery: status }
  }
}
