import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { Inspector } from "./inspector.mjs"
import { liveActions } from "./live.mjs"
import { localProjects } from "./project-choices.mjs"
import { opening } from "./reader.mjs"
import { projectCatalog, projectNavigation, verifyTab } from "./worktree.mjs"

export const serverId = "local"
export const createdAt = "2026-02-16T09:00:00Z"

export function fixture(t, files, { harness = "local-1", parameters = [], ...options } = {}) {
  const data = launchState(t, options, harness)
  data.models.harnesses[0].configOptions.push(...structuredClone(parameters))
  const { live, routes, ticket } = connect(data, files)
  const choice = {
    project: "project",
    harness,
    model: "large",
    effort: "high",
    text: "First draft\n🌱",
    ticket,
    retry: false
  }
  return Object.assign(data, {
    live,
    choice,
    routes,
    start: (fields) => opening("@launch:" + JSON.stringify({ ...choice, ...fields }), live.start)
  })
}

export function loseReply() {
  throw Error("lost response")
}

export function writes(f) {
  return f.log.map((entry) => entry.route)
}

function launchState(t, options, harness) {
  const root = mkdtempSync(join(tmpdir(), "blood-launch-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const directory = realpathSync.native(root)
  const path = join(directory, "project")
  mkdirSync(path)

  return {
    directory,
    path,
    nav: initialNavigation(path, options),
    models: capabilities(harness),
    reads: [],
    inspections: [],
    log: [],
    queue: [],
    snapshots: []
  }
}

function initialNavigation(path, { git, defaultRunLocation, repoKey }) {
  const project = registeredProject("project", path, false)
  if (git !== undefined) project.locations[0].isGitRepository = git
  if (defaultRunLocation) project.defaultRunLocation = defaultRunLocation
  if (repoKey) {
    project.repoKey = repoKey
    project.repoUrl = "https://" + repoKey + ".git"
  }

  return {
    eventCursor: 36,
    projects: [project],
    workspaces: [],
    checkouts: [],
    sessions: [],
    panes: []
  }
}

function connect(data, files) {
  const info = { kind: "local", id: serverId, machineId: "mac" }
  const navigation = structuredClone(data.nav)
  const catalog = projectCatalog(data.models)
  const { routes, ...view } = projectNavigation(info, navigation)
  view.projects = localProjects(info, navigation)

  const live = liveActions({
    info,
    navigation,
    view,
    routes,
    inspector: new Inspector(view.workspaces, routes),
    projectNavigation,
    verifyTab,
    catalog: () => catalog,
    files,
    get: (route) => get(data, route),
    post: (route, body) => post(data, route, body)
  })
  return { live, routes, ticket: view.launch }
}

function registeredProject(id, folderPath, isScratch) {
  const location = { id: id + "-location", createdAt, serverId, projectId: id, folderPath }
  return {
    id,
    createdAt,
    name: "Project",
    origin: "codevisor",
    isScratch,
    locations: [location]
  }
}

function capabilities(id) {
  const harness = { id, name: "Local", readiness: { state: "ready" } }
  const configOptions = [
    { id: "model", category: "model", currentValue: "large", options: [{ value: "large" }] },
    { id: "effort", category: "thought_level", currentValue: "high", options: [{ value: "high" }] }
  ]
  return { harnesses: [{ harness, configOptions }] }
}

async function get(data, route) {
  data.reads.push(route)
  if (route === "projects") return structuredClone(data.nav.projects)
  if (route.startsWith("capabilities?")) {
    const cwd = new URLSearchParams(route.slice("capabilities?".length)).get("cwd")
    data.inspections.push(cwd)
    const models = structuredClone(data.models)
    await data.inspect?.(cwd, models)
    return models
  }
  if (route === "navigation") return structuredClone(data.snapshots.shift() ?? data.nav)
  if (route === "sessions/" + data.session?.id) return structuredClone(data.page)
  if (route === "sessions/" + data.session?.id + "/queue") return structuredClone(data.queue)
  if (data.worktree && route === "projects/project/worktree-setups/" + data.worktree.id)
    return completed(data.worktree)
  throw Error("Unexpected read " + route)
}

async function post(data, route, body) {
  data.log.push({ route, body: structuredClone(body) })
  if (route === "projects/scratch") return scratch(data, body.id)
  if (route === "projects/project/worktree-setups") return setup(data, body.id)
  if (route === "workspaces") return createWorkspace(data, body)
  if (route === "sessions/" + data.session?.id + "/prompt") {
    await data.prompt?.(body)
    return {
      sessionId: data.session.id,
      queueItemId: body.messageId,
      accepted: true,
      delivered: "queued"
    }
  }
  throw Error("Unexpected write " + route)
}

async function scratch(data, id) {
  const existing = data.nav.projects.find((p) => p.id === id)
  if (existing) return existing
  const path = join(data.directory, "scratch")
  mkdirSync(path)
  const project = registeredProject(id, path, true)
  data.nav.projects.push(project)
  await data.scratch?.()
  return project
}

async function setup(data, id) {
  const name = "bluebell"
  const path = join(data.directory, "worktrees.noindex", "project", name)
  mkdirSync(path, { recursive: true })
  const branch = "codevisor/" + name
  data.worktree = { id, projectId: "project", serverId, name, path, branch, createdAt }
  data.nav.eventCursor++
  const status = completed(data.worktree)
  await data.setup?.(status)
  return status
}

function completed(worktree) {
  return { state: "completed", worktreeId: worktree.id, worktree: structuredClone(worktree) }
}

async function createWorkspace(data, body) {
  if (data.failCreate) throw Error("workspace not created")
  const { nav } = data
  const checkout = sessionCheckout(data, body.session)
  const response = present(body, checkout)
  const { workspace, session, pane } = response

  data.session = session
  nav.eventCursor++
  nav.workspaces = [workspace]
  nav.sessions = [session]
  nav.panes = [pane]
  if (!nav.checkouts.some((row) => row.id === checkout.id)) nav.checkouts.push(checkout)

  data.page = deferred(session)
  if (checkout.worktreeId) data.page.setupActivities.push(setupActivity(data.worktree))
  await data.create?.(response)
  return structuredClone(response)
}

function sessionCheckout({ nav, worktree }, { projectId, worktreeName }) {
  const owner = { serverId, createdAt, projectId }
  if (worktreeName === undefined) {
    const project = nav.projects.find((row) => row.id === projectId)
    return { ...owner, id: "checkout", path: project.locations[0].folderPath }
  }
  const prepared = worktree?.name === worktreeName && worktree.projectId === projectId
  if (!prepared) throw Error("Worktree not found")
  return {
    ...owner,
    id: "tree-checkout",
    path: worktree.path,
    worktreeId: worktree.id,
    worktreeName
  }
}

function setupActivity({ id, projectId, name, branch }) {
  return {
    id: "worktree.setup:" + id,
    kind: "worktree.setup",
    subjectId: id,
    worktreeId: id,
    projectId,
    name,
    branch,
    createdAt,
    state: "completed"
  }
}

function present(body, checkout) {
  const { id, projectId, workspaceId, title } = body.session
  const owner = { serverId, createdAt, projectId }
  const checkoutId = checkout.id
  const session = {
    ...owner,
    ...body.session,
    cwd: checkout.path,
    checkoutId,
    sidebarState: "idle",
    agentSessionId: "",
    hasUnreadError: false,
    actionRequired: false,
    pendingPlanApproval: false
  }
  delete session.deferAgentSession
  return {
    workspace: {
      ...owner,
      ...body.workspace,
      name: title,
      handle: checkout.worktreeName ?? "project",
      defaultCheckoutId: checkoutId,
      isArchived: false,
      mainSessionId: id
    },
    session,
    pane: {
      ...body.pane,
      createdAt,
      providerId: "codevisor",
      paneType: "chat",
      revision: 1,
      checkoutId,
      workspaceId,
      resourceKind: "session",
      resourceId: id
    }
  }
}

function deferred(session) {
  return {
    session,
    items: [],
    conversation: [],
    promptQueue: [],
    hasMore: false,
    hasNewer: false,
    eventCursor: 2,
    pendingPlanApproval: false,
    setupActivities: [],
    stateUpdates: [],
    backgroundTasks: []
  }
}
