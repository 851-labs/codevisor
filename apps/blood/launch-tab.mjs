import { validId } from "./records.mjs"

export function selectedTab(values, navigation) {
  if (!values.worktree || !values.tab)
    throw new Error("Choose a worktree tab with --worktree --tab")
  const candidates = navigation.workspaces.flatMap((workspace) =>
    [workspace.home, ...workspace.tabs]
      .filter((tab) => tab?.id === values.tab)
      .map((tab) => ({ tab, archived: workspace.archived === true }))
  )
  if (candidates.length !== 1) throw new Error("Choose one active chat or file, or an archived tab")
  const [{ tab, archived }] = candidates
  if (archived !== values.tab.startsWith("archive:")) throw new Error("This tab is unavailable")
  if (archived) {
    if (
      !validId(tab.id.slice(8)) ||
      !["chat", "empty-chat", "empty-tab", "terminal", "closed"].includes(tab.kind)
    )
      throw new Error("Choose an archived tab")
  } else if (!["file", "chat"].includes(tab.kind ?? "chat"))
    throw new Error("Choose one active chat or file")
  if ((tab.kind === "file" || archived) && values.attachment)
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
