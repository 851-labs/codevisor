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
