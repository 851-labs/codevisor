import { isAbsolute, resolve } from "node:path"

import type {
  Checkout,
  NavigationSnapshot,
  ProjectLocation,
  SessionSummary,
  Workspace,
  WorkspacePane
} from "@codevisor/api"
import type { CodevisorDatabaseService } from "@codevisor/db"
import { Effect } from "effect"

export const syncManagedWorkspace = (
  db: CodevisorDatabaseService,
  snapshot: NavigationSnapshot
): Promise<void> =>
  Effect.runPromise(
    db.writeTogether(() => {
      const local = Effect.runSync(db.getNavigationSnapshot)
      const location = ensureProject(db, snapshot, local)
      const workspace = ensureWorkspace(db, location, snapshot, local)
      if (!workspace) return

      const chats = syncChats(db, workspace, snapshot.sessions, local)
      syncPanes(db, workspace, snapshot.panes, chats, local)
    })
  )

export const managedNavigation = async (
  db: CodevisorDatabaseService,
  snapshot: NavigationSnapshot
): Promise<NavigationSnapshot> => {
  await syncManagedWorkspace(db, snapshot)
  const [source] = snapshot.workspaces
  if (!source) return snapshot

  const local = await Effect.runPromise(db.getWorkspaceSnapshot)
  const stored = local.workspaces.find((item) => sameId(item.id, source.id))
  if (!stored) throw new Error("Missing managed workspace")
  requireOwner(stored, source)

  const workspace = {
    ...stored,
    id: source.id,
    projectId: source.projectId,
    mainSessionId: source.mainSessionId,
    updatedAt: stored.updatedAt ?? source.updatedAt
  }
  const checkouts = local.checkouts.filter((item) => belongsTo(item, workspace))
  const sessions = withChatCheckouts(snapshot, checkouts)
  const panes = visiblePanes(workspace, sessions, local.panes, snapshot.panes)
  const used = new Set([
    workspace.defaultCheckoutId,
    ...sessions.map((chat) => chat.checkoutId),
    ...panes.map((pane) => pane.checkoutId)
  ])
  return {
    ...snapshot,
    workspaces: [workspace],
    sessions,
    panes,
    checkouts: checkouts
      .filter((checkout) => used.has(checkout.id))
      .map((checkout) => ({ ...checkout, projectId: workspace.projectId }))
  }
}

const withChatCheckouts = (snapshot: NavigationSnapshot, checkouts: readonly Checkout[]) => {
  const current = new Map(
    checkouts.filter((item) => !item.retiredAt).map((item) => [item.path, item.id])
  )
  const folder = snapshot.projects[0]!.locations[0]!.folderPath
  return snapshot.sessions.map((session) => {
    const checkoutId = current.get(session.cwd ?? folder)
    return { ...session, checkoutId }
  })
}

const visiblePanes = (
  workspace: Workspace,
  sessions: readonly SessionSummary[],
  local: readonly WorkspacePane[],
  source: readonly WorkspacePane[]
): WorkspacePane[] => {
  const active = new Map(
    sessions.filter((chat) => !chat.isArchived).map((chat) => [chat.id.toLowerCase(), chat])
  )
  const ids = new Map(source.map((pane) => [pane.id.toLowerCase(), pane.id]))
  const panes: WorkspacePane[] = []
  for (const pane of local) {
    if (!sameId(pane.workspaceId, workspace.id)) continue
    if (pane.resourceKind !== "session") {
      panes.push({ ...pane, workspaceId: workspace.id })
      continue
    }
    const chat = active.get(pane.resourceId?.toLowerCase() ?? "")
    if (!chat) continue
    panes.push({
      ...pane,
      id: ids.get(pane.id.toLowerCase()) ?? pane.id,
      workspaceId: workspace.id,
      resourceId: chat.id,
      checkoutId: chat.checkoutId
    })
  }
  return panes
}

const sameId = (a: string | undefined, b: string): boolean => a?.toLowerCase() === b.toLowerCase()

type Owner = Pick<Workspace, "projectId" | "serverId">

const belongsTo = (row: Owner, owner: Owner) =>
  sameId(row.projectId, owner.projectId) && row.serverId === owner.serverId

const requireOwner = (row: Owner, owner: Owner): void => {
  if (!belongsTo(row, owner))
    throw new Error("Managed navigation belongs to another project or server")
}

const assignedProject = (snapshot: NavigationSnapshot) => {
  const [project] = snapshot.projects
  const [location] = project?.locations ?? []
  if (!project || snapshot.projects.length !== 1 || !location || project.locations.length !== 1)
    throw new Error("Expected one assigned project and folder")
  if (!project.id || !sameId(location.projectId, project.id) || !isAbsolute(location.folderPath))
    throw new Error("Invalid managed project location")
  for (const checkout of snapshot.checkouts) requireOwner(checkout, location)
  return { project, location }
}

const checkFolderOwner = (local: NavigationSnapshot, location: ProjectLocation) => {
  const { serverId, folderPath } = location
  const path = resolve(folderPath)
  const usesFolder = (item: ProjectLocation) =>
    item.serverId === serverId && resolve(item.folderPath) === path
  for (const project of local.projects) {
    if (!sameId(project.id, location.projectId) && project.locations.some(usesFolder))
      throw new Error("Managed folder already belongs to another project")
  }
  for (const checkout of local.checkouts) {
    if (checkout.retiredAt || checkout.serverId !== serverId || resolve(checkout.path) !== path)
      continue
    requireOwner(checkout, location)
  }
}

const ensureProject = (
  db: CodevisorDatabaseService,
  snapshot: NavigationSnapshot,
  local: NavigationSnapshot
): ProjectLocation => {
  const { project, location } = assignedProject(snapshot)
  checkFolderOwner(local, location)

  const { serverId, folderPath, isGitRepository } = location
  const id = project.id.toLowerCase()
  const assigned = Effect.runSync(db.getMachineSetting("managed-project-id"))
  if (assigned && assigned !== id) throw new Error("This machine is assigned to another project")

  const existing = local.projects.find((item) => sameId(item.id, id))
  const stored = existing ?? Effect.runSync(db.createProject({ ...project, id, folderPath }))
  const folder = stored.locations.find((item) => item.serverId === serverId)
  if (!folder || folder.folderPath !== folderPath)
    throw new Error("Managed project is bound to another folder or server")
  if (!existing && isGitRepository !== undefined && folder.isGitRepository !== isGitRepository)
    Effect.runSync(db.setProjectLocationGitState(folder.id, isGitRepository))
  if (!assigned) Effect.runSync(db.setMachineSetting("managed-project-id", id))
  return folder
}

const ensureWorkspace = (
  db: CodevisorDatabaseService,
  location: ProjectLocation,
  snapshot: NavigationSnapshot,
  local: NavigationSnapshot
): Workspace | undefined => {
  const [source] = snapshot.workspaces
  if (!source && !snapshot.sessions.length && !snapshot.panes.length) return undefined
  if (!source?.id || snapshot.workspaces.length !== 1)
    throw new Error("Expected one assigned workspace")
  requireOwner(source, location)
  const rootDirectory = location.folderPath
  if (source.rootDirectory !== undefined && source.rootDirectory !== rootDirectory)
    throw new Error("Managed workspace is outside the assigned folder")

  const id = source.id.toLowerCase()
  const existing = local.workspaces.find((item) => sameId(item.id, id))
  if (existing) {
    requireOwner(existing, location)
    const root = local.checkouts.find((checkout) => checkout.id === existing.defaultCheckoutId)
    if (root) requireOwner(root, location)
    if (existing.isArchived) return undefined
    if (!existing.rootDirectory) Effect.runSync(db.updateWorkspace(id, { rootDirectory }))
  } else {
    const created = Effect.runSync(
      db.upsertWorkspace({ ...source, id, projectId: location.projectId, rootDirectory })
    )
    requireOwner(created, location)
  }
  const workspace = { ...source, id, projectId: location.projectId }
  const main = local.sessions.find((chat) => chat.id === existing?.mainSessionId)
  if (!main || !isOlder(source, main)) syncWorkspaceName(db, workspace, existing)
  return workspace
}

const isOlder = (incoming: Workspace | SessionSummary, existing: SessionSummary) =>
  (incoming.updatedAt ?? incoming.createdAt) < (existing.updatedAt ?? existing.createdAt)

type Fields = Readonly<Record<string, string | boolean>>

const fieldValues = (fields: Fields | undefined): string | undefined => {
  if (!fields || !Object.keys(fields).length) return undefined
  return JSON.stringify(fields, Object.keys(fields).toSorted())
}

const followsCloud = (
  db: CodevisorDatabaseService,
  key: string,
  current: Fields | undefined,
  incoming: Fields
) => {
  const previous = Effect.runSync(db.getMachineSetting(key))
  const next = fieldValues(incoming)
  if (next === previous) return false
  Effect.runSync(db.setMachineSetting(key, next))
  return fieldValues(current) === previous
}

const workspaceName = ({ name, hasCustomName }: Workspace) => ({ name, hasCustomName })

const syncWorkspaceName = (
  db: CodevisorDatabaseService,
  source: Workspace,
  existing?: Workspace
) => {
  const key = `managed-workspace-name:${source.id}`
  const next = workspaceName(source)
  if (!followsCloud(db, key, existing && workspaceName(existing), next)) return
  if (!existing?.mainSessionId || !sameId(source.mainSessionId, existing.mainSessionId)) return
  Effect.runSync(db.updateWorkspace(source.id, next))
}

interface ProjectedChat {
  readonly before: SessionSummary | undefined
  readonly title: string
  readonly archived: boolean
}

const mainFirst = (sessions: readonly SessionSummary[], workspace: Workspace) => {
  const id = workspace.mainSessionId
  if (!id) return sessions
  const main = sessions.find((chat) => sameId(chat.id, id))
  if (!main) throw new Error("Missing main chat for managed workspace")
  return [main, ...sessions.filter((chat) => chat !== main)]
}

const syncChats = (
  db: CodevisorDatabaseService,
  workspace: Workspace,
  sessions: readonly SessionSummary[],
  local: NavigationSnapshot
) => {
  const current = new Map(local.sessions.map((session) => [session.id, session]))
  const chats = new Map<string, ProjectedChat>()
  for (const session of mainFirst(sessions, workspace)) {
    requireOwner(session, workspace)
    const id = session.id.toLowerCase()
    if (!id || chats.has(id) || !sameId(session.workspaceId, workspace.id))
      throw new Error("Invalid chat assignment for managed workspace")

    const before = current.get(id)
    let chat: SessionSummary
    if (before) chat = refreshChat(db, workspace, before, session)
    else chat = createChat(db, workspace, session)
    requireOwner(chat, workspace)

    const archived = session.isArchived || chat.isArchived || workspace.isArchived
    if (archived && !chat.isArchived) Effect.runSync(db.archiveSession(id))
    if (session.isDetached && !chat.isDetached) Effect.runSync(db.detachSession(id))
    chats.set(id, { before, title: chat.title, archived })
  }
  return chats
}

const createChat = (
  db: CodevisorDatabaseService,
  workspace: Workspace,
  session: SessionSummary
) => {
  trackChatFields(db, session)
  return Effect.runSync(
    db.createSession({
      id: session.id.toLowerCase(),
      projectId: workspace.projectId,
      workspaceId: workspace.id,
      harnessId: session.harnessId,
      agentSessionId: session.agentSessionId,
      title: session.title,
      origin: session.origin,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      createdBy: session.createdBy,
      createdByAgentId: session.createdByAgentId,
      createdByAgentMachineId: session.createdByAgentMachineId,
      forkedFromAgentId: session.forkedFromAgentId,
      forkedFromAgentMachineId: session.forkedFromAgentMachineId,
      labels: session.labels,
      configSelections: session.configSelections
    })
  )
}

const trackChatFields = (
  db: CodevisorDatabaseService,
  session: SessionSummary,
  local?: SessionSummary
) => {
  const id = session.id.toLowerCase()
  const { labels, configSelections } = session
  const relabeled = labels && followsCloud(db, `managed-labels:${id}`, local?.labels, labels)
  const configured =
    configSelections &&
    followsCloud(db, `managed-config:${id}`, local?.configSelections, configSelections)
  return { relabeled, configured }
}

const refreshChat = (
  db: CodevisorDatabaseService,
  workspace: Workspace,
  existing: SessionSummary,
  session: SessionSummary
): SessionSummary => {
  requireOwner(existing, workspace)
  if (existing.workspaceId !== workspace.id || existing.harnessId !== session.harnessId)
    throw new Error("Managed chat is bound to another workspace or harness")
  if (existing.isArchived || existing.isDetached) return existing
  if (isOlder(session, existing)) return existing

  const { id } = existing
  const { title, agentSessionId, updatedAt, labels, configSelections } = session
  let chat = existing
  if (title !== existing.title) {
    chat =
      Effect.runSync(db.updateSessionTitleFromHarness(id, title)) ??
      Effect.runSync(db.getSessionSummary(id))
  }

  const started = agentSessionId !== undefined && !existing.agentSessionId
  const touched = updatedAt !== undefined && updatedAt !== existing.updatedAt
  const { relabeled, configured } = trackChatFields(db, session, existing)
  if (started || touched || relabeled) {
    chat = Effect.runSync(
      db.updateSession(id, {
        agentSessionId: existing.agentSessionId ?? agentSessionId,
        updatedAt,
        labels: relabeled ? labels : undefined
      })
    )
  }
  if (configured && configSelections)
    Effect.runSync(db.replaceSessionConfigSelections(id, configSelections))
  return chat
}

const refreshPane = (db: CodevisorDatabaseService, pane: WorkspacePane, chat: ProjectedChat) => {
  if (pane.providerId !== "codevisor" || pane.paneType !== "chat") return
  if (chat.before?.isArchived) return
  if (chat.archived) {
    Effect.runSync(db.deleteWorkspacePane(pane.workspaceId, pane.id))
    return
  }
  if (pane.title === chat.before?.title && pane.title !== chat.title)
    Effect.runSync(db.updateWorkspacePane(pane.workspaceId, pane.id, { title: chat.title }))
}

const requirePaneOwner = (pane: WorkspacePane, workspace: Workspace) => {
  const foreign =
    pane.resourceServerId !== undefined && pane.resourceServerId !== workspace.serverId
  if (foreign || !sameId(pane.workspaceId, workspace.id))
    throw new Error("Managed chat pane belongs to another workspace or server")
}

const syncPanes = (
  db: CodevisorDatabaseService,
  workspace: Workspace,
  panes: readonly WorkspacePane[],
  chats: ReadonlyMap<string, ProjectedChat>,
  local: NavigationSnapshot
) => {
  const ids = new Set(local.panes.map((pane) => pane.id.toLowerCase()))
  const shown = new Set<string>()
  for (const pane of local.panes) {
    if (pane.resourceKind !== "session" || !pane.resourceId) continue
    const resourceId = pane.resourceId.toLowerCase()
    const chat = chats.get(resourceId)
    if (!chat) continue
    requirePaneOwner(pane, workspace)
    shown.add(resourceId)
    refreshPane(db, pane, chat)
  }
  for (const pane of panes) {
    if (pane.resourceKind !== "session") continue
    requirePaneOwner(pane, workspace)
    const id = pane.id.toLowerCase()
    const resourceId = pane.resourceId?.toLowerCase() ?? ""
    const chat = chats.get(resourceId)
    if (!chat || !id) throw new Error("Missing managed chat for pane")
    if (chat.archived || chat.before || shown.has(resourceId)) continue
    if (ids.has(id)) throw new Error("Managed chat pane ID is already in use")

    Effect.runSync(
      db.upsertWorkspacePane(workspace.id, {
        id,
        providerId: "codevisor",
        paneType: "chat",
        title: pane.title,
        resourceKind: "session",
        resourceId,
        createdAt: pane.createdAt
      })
    )
    ids.add(id)
    shown.add(resourceId)
  }
}
