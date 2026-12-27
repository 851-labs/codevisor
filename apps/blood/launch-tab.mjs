export function selectedTab(values, navigation) {
  if (!values.worktree || !values.tab)
    throw new Error("Choose a worktree tab with --worktree --tab")
  const candidates = navigation.workspaces
    .flatMap((workspace) => [workspace.home, ...workspace.tabs])
    .filter((tab) => tab?.id === values.tab)
  const [tab] = candidates
  if (candidates.length !== 1 || !["file", "chat"].includes(tab.kind ?? "chat"))
    throw new Error("Choose one active chat or file")
  if (tab.kind === "file" && values.attachment)
    throw new Error("Attachments need a visible composer.")
  return tab
}

export async function openTab(tab, open) {
  const page = await open(tab.id)
  if (
    page?.ok !== true ||
    page.route !== tab.id ||
    (tab.kind === "file") !== (typeof page.document === "string")
  )
    throw new Error("This tab is unavailable")
  return page
}
