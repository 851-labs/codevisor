import {
  SessionSummary,
  type NavigationDelta,
  type NavigationSnapshot,
  type Project
} from "@codevisor/api"
import type { MachineSessionRoutes } from "@codevisor/machine-routes"
import { productionFoodWorktreeNames } from "@codevisor/worktrees"
import { Schema } from "effect"

const decode = Schema.decodeUnknownSync(Schema.Array(SessionSummary))
type ShellEvents = NonNullable<MachineSessionRoutes["shellEvents"]>
type ShellSocket = Parameters<ShellEvents>[1]

const refreshInterval = 20_000
const changeDelay = 750

const workspaceHandle = (workspaceId: string) => {
  const suffix = Number.parseInt(workspaceId.slice(-8), 16)
  return productionFoodWorktreeNames[suffix % productionFoodWorktreeNames.length] ?? workspaceId
}

const snapshotFor = (
  project: Project,
  sessions: readonly SessionSummary[],
  eventCursor: number
): NavigationSnapshot => {
  const main = sessions.find((session) => !session.createdByAgentId) ?? sessions[0]
  const workspaceId = main?.workspaceId
  const empty = {
    eventCursor,
    projects: [project],
    sessions: [],
    workspaces: [],
    panes: [],
    checkouts: []
  }
  if (!main || !workspaceId) return empty
  const location = project.locations[0]!
  return {
    ...empty,
    sessions,
    workspaces: [
      {
        id: workspaceId,
        serverId: location.serverId,
        projectId: project.id,
        name: main.title || project.name,
        handle: main.worktreeName || workspaceHandle(workspaceId),
        hasCustomName: false,
        rootDirectory: location.folderPath,
        isArchived: false,
        createdAt: main.createdAt,
        updatedAt: main.updatedAt,
        mainSessionId: main.id
      }
    ],
    panes: sessions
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
  }
}

export const runnerNavigation = (project: Project, load: () => Promise<unknown>) => {
  let current: NavigationSnapshot | undefined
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
    if (current && JSON.stringify(sessions) === JSON.stringify(current.sessions)) return current
    const previous = current
    current = snapshotFor(project, sessions, Math.max(Date.now(), (previous?.eventCursor ?? 0) + 1))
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
  const read = () => {
    reading ??= refresh().finally(() => {
      reading = undefined
    })
    return reading
  }
  let dirty = false
  const schedule = () => {
    if (!listeners.size || timer) return
    let delay = refreshInterval
    if (!current?.sessions.length) delay = 2_000
    if (dirty) delay = changeDelay
    timer = setTimeout(() => {
      timer = undefined
      if (reading && dirty) return schedule()
      dirty = false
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
    if (!listeners.size || dirty) return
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
        dirty = false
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
  return { changed, shellEvents, discover }
}
