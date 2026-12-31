import { chatMembership, directChat } from "./delivery-rules.mjs"
import { safeProjectPath } from "./settings-projects.mjs"

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

export function localPaneSource(home, navigation) {
  if (!home || !uuid.test(home.id) || !safeProjectPath(home.root)) return undefined
  const membership = chatMembership(home, navigation)
  if (!membership) return undefined
  const { summary, project, checkout, pane } = membership
  const owner = navigation.workspaces.find((row) => row.id === home.workspaceId)
  if (
    owner.mainSessionId !== home.id ||
    owner.defaultCheckoutId !== checkout.id ||
    owner.rootDirectory !== home.root ||
    !directChat(home, checkout, summary)
  )
    return undefined
  return { ...home, projectCreated: project.createdAt, paneCreated: pane.createdAt }
}

export function samePane(row, workspace, expected) {
  return (
    row?.workspaceId === workspace &&
    row.createdAt &&
    Object.entries(expected).every(([key, value]) => row[key] === value)
  )
}
