import { validId } from "./records.mjs"
import { assignedSandbox } from "./remote-checkout.mjs"
import { sideDestination } from "./side-destination.mjs"

const accepted = new Set([
  "id",
  "projectId",
  "workspaceId",
  "worktreeName",
  "harnessId",
  "harnessAccountId",
  "title",
  "origin",
  "configSelections",
  "createdBy",
  "deferAgentSession"
])
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export function remoteSession(info, listing, body) {
  if (
    !body ||
    !uuid.test(body.id) ||
    body.createdBy !== "user" ||
    body.origin !== "codevisor" ||
    body.deferAgentSession !== true ||
    !validId(body.harnessId) ||
    !validId(body.workspaceId) ||
    !validId(body.projectId) ||
    !Object.keys(body).every((key) => accepted.has(key)) ||
    listing.sessions.some((item) => item.id.toLowerCase() === body.id)
  )
    return false
  const sandbox = assignedSandbox(info)
  if (sandbox) {
    if (
      body.workspaceId !== sandbox.workspaceId ||
      body.projectId !== sandbox.remoteProjectId ||
      body.worktreeName !== undefined
    )
      return false
    if (!listing.workspaces[0].mainSessionId) return listing.sessions.length === 0
  }
  const target = sideDestination(info.id, listing, body.workspaceId, info)
  return body.projectId === target.project && body.worktreeName === target.worktree?.name
}
