import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { projectSkills } from "./composer-skills.mjs"
import { checkoutIdentity } from "./delivery.mjs"
import { resolveConfiguration } from "./launch-config.mjs"
import { localFolder, verifyProject } from "./launch-project.mjs"
import {
  inspectWorkspace,
  sideBody,
  verifySideReceipt,
  verifyOpening,
  verifyWorkspace,
  workspaceBody
} from "./launch-workspace.mjs"
import { WorktreeSetup } from "./launch-worktree.mjs"
import { offeredParameters } from "./model-scope.mjs"
import { retainPlanDraft, selectedPlan, startInPlan } from "./opening-plan.mjs"
import { launchOffer, verifyProjectSkill } from "./opening-skills.mjs"
import { promptInput, requireFiles, slashToken } from "./prompt-input.mjs"
import { validId } from "./records.mjs"
import { assignedSandbox } from "./remote-checkout.mjs"
import { ChangedOwner } from "./side-targets.mjs"

function offered(request, catalog) {
  if (
    !Array.isArray(catalog) ||
    !validId(request.harness) ||
    !request.prompt ||
    !["projectDirectory", "newWorktree", "sideChat"].includes(request.location) ||
    (request.location !== "projectDirectory" && !request.project) ||
    (request.location === "sideChat" ? !validId(request.workspace) : request.workspace !== "") ||
    typeof request.model !== "string" ||
    typeof request.effort !== "string" ||
    !(request.project === "" || validId(request.project))
  )
    return false
  const matches = catalog.filter((p) => p.id === request.harness)
  return (
    matches.length === 1 &&
    offeredParameters(matches[0], request.parameters) &&
    matches[0].models.some((m) => m.id === request.model) &&
    (!request.effort || matches[0].efforts.some((e) => e.id === request.effort))
  )
}

function requestKey(request, offer, plan) {
  const { ticket, project, harness, model, effort, parameters = [] } = request
  const needsSkill =
    (request.skill_ticket !== undefined && request.skill_ticket !== "") || slashToken(request.text)
  const location = request.run_location === undefined ? "projectDirectory" : request.run_location
  return {
    ticket,
    project,
    location,
    workspace: request.workspace === undefined ? "" : request.workspace,
    harness,
    model,
    effort,
    parameters,
    offer,
    plan,
    prompt: needsSkill && !offer ? undefined : promptInput(request, offer?.skill)
  }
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
  if (creation.receipt) {
    const { sessionCreated, account } = creation.receipt
    if (sessionCreated !== found.sessionCreated || account !== found.account)
      throw new WorkspaceConflict("New session identity changed")
  }
  if (creation.kind === "confirmed") {
    if (!isDeepStrictEqual(creation.identity, found)) throw new WorkspaceConflict("Opening changed")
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

  get reservation() {
    const attempt = this.#current
    if (!attempt) return undefined
    return {
      workspace: attempt.key.workspace ? undefined : attempt.workspace,
      session: attempt.session
    }
  }

  get ticket() {
    return this.#ticket
  }

  async start(request) {
    const rejected = { route: "@launch", ok: false }
    if (typeof request?.retry !== "boolean" || !validId(request.ticket)) return rejected
    const previous = this.#last?.key.ticket === request.ticket ? this.#last.key : this.#current?.key
    let plan
    try {
      plan = selectedPlan(request, previous, this.#api.plan)
    } catch {
      if (request.ticket !== this.#ticket || this.#current || request.retry) return rejected
      return this.#finish({ ticket: request.ticket }, { delivery: "blocked", reason: "model" })
    }
    const key = requestKey(request, launchOffer(request, previous, this.#api.skill), plan)
    const sandbox = assignedSandbox(this.#api.info)
    if (
      sandbox &&
      (key.project !== sandbox.remoteProjectId ||
        !(
          (key.location === "projectDirectory" && !key.workspace) ||
          (key.location === "sideChat" &&
            key.workspace === sandbox.workspaceId &&
            this.#api.sides?.has(key.workspace))
        ))
    )
      return rejected
    if (isDeepStrictEqual(key, this.#last?.key)) return this.#last.reply
    if (key.ticket !== this.#ticket) return rejected
    if (this.#current) {
      if (this.#current.busy || !request.retry || !isDeepStrictEqual(key, this.#current.key))
        return rejected
    } else {
      if (request.retry) return rejected
      const catalog = this.#api.catalog(key)
      if (!offered(key, catalog)) return this.#finish(key, { delivery: "blocked", reason: "model" })
      this.#current = {
        key,
        provider: catalog.find((item) => item.id === key.harness),
        project: key.project || randomUUID(),
        workspace: sandbox?.workspaceId || key.workspace || randomUUID(),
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
      const uncertain = attempt.awaitingScratch || attempt.setup?.pending || attempt.creation
      if (!uncertain || error instanceof WorkspaceConflict || error instanceof ChangedOwner)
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

  async #settings(attempt, path) {
    const selected = await resolveConfiguration(this.#api.get, path, attempt.key)
    const { matchesAccount } = this.#api
    if (matchesAccount && !matchesAccount(attempt.provider, selected.account))
      throw new WorkspaceConflict("The active harness account changed.")
    return attempt.key.offer ? { ...selected, skill: attempt.key.offer.skill } : selected
  }

  async #plan(attempt) {
    const { server, get, post, projects } = this.#api
    const { key, workspace, session, project } = attempt
    this.#checkFiles(attempt)
    attempt.stage = "project"
    if (key.location === "sideChat") {
      const side = this.#api.sides?.lookup(key)
      if (!side) throw new WorkspaceConflict("Side chat unavailable")
      const worktree = await this.#api.sides.verify(side, await get("navigation"))
      attempt.stage = "model"
      const settings = await this.#settings(attempt, side.path)
      return Object.freeze({
        ...side,
        side,
        worktree,
        session,
        harness: key.harness,
        ...key.prompt,
        ...settings
      })
    }
    let folder = projects.get(project)
    if (!key.project) {
      await verifyProjectSkill((route) => projectSkills(get, route), key.offer)
      attempt.awaitingScratch = true
      const created = await post("projects/scratch", { id: project })
      attempt.awaitingScratch = false
      folder = localFolder([created], server, project, true)
    }
    if (!folder) throw new Error("Project unavailable")
    const { repository, ...registered } = folder
    attempt.source ??= Object.freeze({
      ...registered,
      sandbox: assignedSandbox(this.#api.info),
      server,
      workspace,
      session,
      harness: key.harness,
      ...key.prompt,
      identity: checkoutIdentity(folder.path, this.#api.info),
      repository: key.location === "newWorktree" ? repository : undefined
    })
    const source = attempt.source
    if (key.location === "newWorktree" && !source.repository)
      throw new WorkspaceConflict("This project cannot prepare a worktree")
    await this.#verifySource(source)
    attempt.stage = "model"
    attempt.settings ??= await this.#settings(attempt, source.path)
    if (key.location === "projectDirectory")
      return Object.freeze({ ...source, ...attempt.settings })
    return this.#worktree(attempt)
  }

  async #verifySource(source) {
    const projects = await this.#api.get("projects")
    try {
      verifyProject(source, projects)
    } catch (cause) {
      throw new WorkspaceConflict("Project changed", { cause })
    }
  }

  async #worktree(attempt) {
    const { source, settings } = attempt
    const { get, post } = this.#api
    attempt.setup ??= new WorktreeSetup({
      project: source.project,
      server: source.server,
      source: source.path,
      get,
      post: async (path, body) => {
        this.#checkFiles(attempt)
        attempt.stage = "worktree"
        await this.#verifySource(source)
        return post(path, body)
      }
    })
    attempt.stage = "worktree"
    const worktree = await attempt.setup.prepare()
    const plan = {
      ...source,
      source: source.path,
      sourceIdentity: source.identity,
      worktree,
      path: worktree.path,
      identity: checkoutIdentity(worktree.path, this.#api.info)
    }
    if (isDeepStrictEqual(plan.identity, source.identity))
      throw new WorkspaceConflict("The worktree reuses the project directory")
    await this.#verifySource(plan)
    attempt.stage = "model"
    const ready = await this.#settings(attempt, plan.path)
    if (!isDeepStrictEqual(ready, settings)) throw new WorkspaceConflict("Configuration changed")
    return Object.freeze({ ...plan, ...ready })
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
    if (plan.side) await this.#api.sides.verify(plan.side, listing, plan.worktree)
    this.#checkFiles(attempt)
    if (current.kind === "existing") return listing
    if (plan.side) this.#api.sides.requireRoom(plan.side, listing)
    return this.#createWorkspace(attempt, listing.eventCursor, current.checkout)
  }

  async #createWorkspace(attempt, before, checkout) {
    const { get, post } = this.#api
    const { plan } = attempt
    attempt.stage = "workspace"
    const existing = plan.side || plan.sandbox
    const body = existing ? sideBody(plan) : workspaceBody(plan)
    attempt.creation = { kind: "pending", before, cursor: before, checkout }
    const response = await post(existing ? "sessions" : "workspaces", body)
    try {
      if (existing) verifySideReceipt(plan, response)
      else verifyWorkspace(plan, response)
    } catch (cause) {
      throw new WorkspaceConflict("Unexpected workspace creation response", { cause })
    }
    if (existing) {
      attempt.creation.kind = "observed"
      attempt.creation.receipt = {
        sessionCreated: response.createdAt,
        account: response.harnessAccountId
      }
    } else {
      attempt.creation = {
        ...attempt.creation,
        kind: "confirmed",
        identity: openingIdentity(response)
      }
    }

    attempt.stage = "open"
    const fresh = await get("navigation")
    reconcileWorkspace(attempt, fresh)
    if (plan.side) await this.#api.sides.verify(plan.side, fresh, plan.worktree)
    return fresh
  }

  async #open(attempt, listing) {
    const { register, delivery } = this.#api
    const { key, plan, creation } = attempt
    attempt.stage = "open"
    const opened = register(plan, listing)
    const validate = (navigation, page, queue, agent) => {
      verifyProject(plan, navigation.projects)
      verifyOpening(plan, navigation, page, queue, creation.cursor, agent)
      const workspace = navigation.workspaces.find((row) => row.id === plan.workspace)
      const pane = navigation.panes.find((row) => row.id === plan.session)
      if (
        !isDeepStrictEqual(
          openingIdentity({ workspace, pane, session: page.session }),
          creation.identity
        )
      )
        throw new Error("Opening changed")
      creation.cursor = navigation.eventCursor
    }
    let approval
    if (key.plan) {
      try {
        approval = await startInPlan(this.#api, key, opened.route, validate)
      } catch {
        const failure = { delivery: "blocked", reason: "mode" }
        if (!plan.side) return { ...failure, workspace: opened.workspace, before: opened.before }
        if (await retainPlanDraft(this.#api.check, opened.route, validate)) {
          opened.confirm()
          return { ...failure, key: plan.workspace, side: opened.side }
        }
        opened.cancel()
        return { delivery: "blocked", reason: "owner" }
      }
    }
    const status = await delivery.opening(
      opened.route,
      key.ticket,
      key.prompt.text,
      plan.identity,
      approval?.verify ?? validate,
      key.prompt.files,
      key.offer,
      approval?.prepare
    )
    if (plan.side) {
      if (status === "blocked" && !(await delivery.retainOpening(opened.route, key.ticket))) {
        opened.cancel()
        return { delivery: "blocked", reason: "owner" }
      }
      opened.confirm()
      return { key: plan.workspace, side: opened.side, delivery: status }
    }
    return { workspace: opened.workspace, before: opened.before, delivery: status }
  }
}
