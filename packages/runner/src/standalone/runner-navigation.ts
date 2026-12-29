import {
  SessionSummary,
  type NavigationDelta,
  type NavigationSnapshot,
  type Project,
  type UpdateWorkspaceRequest,
  type Workspace
} from "@codevisor/api"
import { HttpFailure, type MachineSessionRoutes } from "@codevisor/machine-routes"
import { productionFoodWorktreeNames } from "@codevisor/worktrees"
import { Schema } from "effect"

import type { sessionRequest } from "./session-routes.js"

const NavigationSession = Schema.Struct({
  ...SessionSummary.fields,
  workspace: Schema.optionalKey(
    Schema.Struct({ name: Schema.String, hasCustomName: Schema.Boolean })
  )
})
type NavigationSession = typeof NavigationSession.Type
const decode = Schema.decodeUnknownSync(Schema.Array(NavigationSession))
const decodeMain = Schema.decodeUnknownSync(NavigationSession)
type ShellEvents = NonNullable<MachineSessionRoutes["shellEvents"]>
type ShellSocket = Parameters<ShellEvents>[1]

const refreshInterval = 20_000
const changeDelay = 750

const workspaceHandle = (workspaceId: string) => {
  const suffix = Number.parseInt(workspaceId.slice(-8), 16)
  return productionFoodWorktreeNames[suffix % productionFoodWorktreeNames.length] ?? workspaceId
}

export const changeWorkspace = async (
  project: Project,
  workspaceId: string,
  patch: UpdateWorkspaceRequest,
  request: ReturnType<typeof sessionRequest>
) => {
  const fields = Object.keys(patch)
  const archive = patch.isArchived === true && fields.length === 1
  if (archive) return { kind: "archive" } as const

  const renameOnly = fields.every((field) => field === "name" || field === "hasCustomName")
  const name = patch.name?.trim()
  if (!renameOnly || !name) throw new HttpFailure(400, "Choose a workspace name or archive it")

  const body = { workspaceId, name, hasCustomName: patch.hasCustomName ?? true }
  const main = decodeMain(await request(project.id, "rename-workspace", "", body))
  if (main.workspaceId?.toLowerCase() !== workspaceId || !main.workspace)
    throw new HttpFailure(502, "Cloud didn't return the renamed workspace")
  return { kind: "renamed", workspace: workspaceFor(project, main, workspaceId) } as const
}

const workspaceFor = (project: Project, main: NavigationSession, id: string) => {
  const location = project.locations[0]!
  return {
    id,
    serverId: location.serverId,
    projectId: project.id,
    name: main.workspace?.name || main.title || project.name,
    handle: main.worktreeName || workspaceHandle(id),
    hasCustomName: main.workspace?.hasCustomName ?? false,
    rootDirectory: location.folderPath,
    isArchived: false,
    createdAt: main.createdAt,
    updatedAt: main.updatedAt,
    mainSessionId: main.id
  } satisfies Workspace
}

const snapshotFor = (
  project: Project,
  entries: readonly NavigationSession[],
  eventCursor: number
): NavigationSnapshot => {
  const main =
    entries.find((session) => session.workspace) ??
    entries.find((session) => !session.createdByAgentId) ??
    entries[0]
  const workspaceId = main?.workspaceId
  const base = { eventCursor, projects: [project], checkouts: [] }
  if (!main || !workspaceId) return { ...base, sessions: [], workspaces: [], panes: [] }

  const sessions = entries.map(({ workspace: _workspace, ...session }) => session)
  return {
    ...base,
    sessions,
    workspaces: [workspaceFor(project, main, workspaceId)],
    panes: chatPanes(sessions, workspaceId)
  }
}

const chatPanes = (
  sessions: readonly SessionSummary[],
  workspaceId: string
): NavigationSnapshot["panes"] =>
  sessions
    .filter((session) => !session.isArchived)
    .map((session) => ({
      id: session.id,
      workspaceId,
      providerId: "codevisor",
      paneType: "chat",
      title: session.title,
      resourceKind: "session",
      resourceId: session.id,
      revision: 1,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt
    }))

export type ProjectNavigation = (snapshot: NavigationSnapshot) => Promise<NavigationSnapshot>

export const runnerNavigation = (
  project: Project,
  load: () => Promise<unknown>,
  projectNavigation?: ProjectNavigation
) => {
  let current: NavigationSnapshot | undefined
  let lastEntries: string | undefined
  let reading: Promise<NavigationSnapshot> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const listeners = new Set<ShellSocket>()
  const send = (socket: ShellSocket, kind: string, payload: unknown = {}) => {
    if (socket.readyState !== socket.OPEN) return
    if (socket.bufferedAmount > 4 * 1024 * 1024) return socket.close(1013, "Reconnect to catch up")
    socket.send(
      JSON.stringify({
        kind,
        id: current!.eventCursor,
        subjectId: project.id,
        serverId: project.locations[0]!.serverId,
        createdAt: new Date().toISOString(),
        payload
      })
    )
  }
  const refresh = async () => {
    const sessions = decode(await load())
    const source = snapshotFor(project, sessions, 0)
    let snapshot = source
    if (projectNavigation) snapshot = await projectNavigation(source)
    const entries = JSON.stringify(snapshot)
    if (current && entries === lastEntries) return current
    lastEntries = entries
    const previous = current
    current = { ...snapshot, eventCursor: Math.max(Date.now(), (previous?.eventCursor ?? 0) + 1) }
    if (!listeners.size) return current
    const deleted: Array<NavigationDelta["deleted"][number]> = []
    const remaining = new Set(sessions.map((session) => session.id))
    for (const session of previous?.sessions ?? []) {
      if (remaining.has(session.id)) continue
      deleted.push({ table: "sessions", id: session.id })
    }
    const visible = new Set(current.panes.map((pane) => pane.id))
    for (const pane of previous?.panes ?? []) {
      if (!visible.has(pane.id)) deleted.push({ table: "workspace_panes", id: pane.id })
    }
    for (const workspace of previous?.workspaces ?? []) {
      if (!current.workspaces.some((next) => next.id === workspace.id))
        deleted.push({ table: "workspaces", id: workspace.id })
    }
    for (const socket of listeners) send(socket, "navigation.changed", { ...current, deleted })
    return current
  }
  let dirty = false
  const read = (): Promise<NavigationSnapshot> => {
    if (reading && dirty) return reading.then(read)
    if (reading) return reading
    dirty = false
    reading = refresh().finally(() => {
      reading = undefined
    })
    return reading
  }
  const schedule = () => {
    if (!listeners.size || timer) return
    let delay = refreshInterval
    if (!current?.sessions.length) delay = 2_000
    if (dirty) delay = changeDelay
    timer = setTimeout(() => {
      timer = undefined
      void read()
        .then(() => {
          for (const socket of listeners) send(socket, "keepalive")
          schedule()
        })
        .catch(() => {
          for (const socket of listeners) socket.close(1011, "Couldn't read navigation")
        })
    }, delay)
  }
  const changed = () => {
    if (dirty) return
    dirty = true
    clearTimeout(timer)
    timer = undefined
    schedule()
  }
  const shellEvents: ShellEvents = (since, socket) => {
    socket.once("close", () => {
      listeners.delete(socket)
      if (!listeners.size) {
        clearTimeout(timer)
        timer = undefined
      }
    })
    void read()
      .then((snapshot) => {
        if (socket.readyState !== socket.OPEN) return
        if (since !== snapshot.eventCursor && since !== Number.MAX_SAFE_INTEGER) {
          send(socket, "snapshot_required")
          socket.close()
          return
        }
        listeners.add(socket)
        send(socket, "keepalive")
        schedule()
      })
      .catch(() => socket.close(1011, "Couldn't open navigation"))
  }
  const discover = async (url: URL) => {
    switch (url.pathname) {
      case "/v1/navigation":
        return read()
      case "/v1/workspaces":
        return (await read()).workspaces
      case "/v1/workspace-panes":
        return (await read()).panes
      case "/v1/sessions":
        return (await read()).sessions
      case "/v1/events/cursor":
        return { cursor: (await read()).eventCursor }
      default:
        return undefined
    }
  }
  return { changed, shellEvents, discover, read }
}
