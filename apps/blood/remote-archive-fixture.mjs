export function archiveOffice(data, archived = true) {
  const nav = data.nav
  const workspace = nav.workspaces[0]
  workspace.isArchived = archived
  const when = "2026-12-18T09:10:00Z"
  for (const row of [workspace, nav.sessions[0], data.page.session]) {
    row.isArchived = archived
    if (archived) row.archivedAt = when
    else delete row.archivedAt
  }
  data.page.eventCursor = ++nav.eventCursor
  return "archive:" + nav.panes[0].id
}

export function archiveServer(data) {
  const writes = []
  const server = { writes, tasks: [], trees: [] }
  const read = data.get
  data.get = (path) => {
    if (path === "projects/project/worktrees") return structuredClone(server.trees)
    return read(path)
  }
  data.archive = (method, path, body) => {
    const nav = data.nav
    const row = nav.workspaces[0]
    const route = "workspaces/" + row.id
    if (path === "sessions/wait") {
      server.tasks.push(body)
      const session = nav.sessions.find((s) => s.id === body.ids[0])
      const value = {
        timedOut: false,
        sessions: [{ id: session.id, sidebarState: session.sidebarState }]
      }
      return { status: 200, value: server.idle?.(value) ?? value }
    }
    writes.push({ method, path, body })
    if (server.reject) return { status: 409, value: {} }
    const archive = path === route + "/archive" && method === "POST"
    if (!archive && (path !== route || method !== "PATCH")) throw new Error("Unknown operation")
    archiveOffice(data, archive)
    const value = archive ? { workspaceId: row.id, archived: true } : row
    return server.result?.(value) ?? { status: 200, value }
  }
  return server
}
