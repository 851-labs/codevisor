import { providerId } from "./question-fields.mjs"
import { directoryRead } from "./remote-directories.mjs"
import { terminalPaneRoute } from "./remote-terminal.mjs"
import { imagePath, treePath } from "./remote-tree.mjs"
import { attachmentName } from "./staging.mjs"
import { taskOperation } from "./task-paths.mjs"

export const remoteUploadLimit = 32 * 1024 * 1024

export function uploadPath(path) {
  if (typeof path !== "string" || !path.startsWith("files?name=")) return false
  const encoded = path.slice("files?name=".length)
  try {
    const name = decodeURIComponent(encoded)
    return Buffer.byteLength(name) <= 210 && encodeURIComponent(attachmentName(name)) === encoded
  } catch {
    return false
  }
}

export function downloadPath(path) {
  return imagePath(path) || (typeof path === "string" && /^files\/[a-z0-9_-]{1,128}$/i.test(path))
}

function questionPath(path) {
  const match = /^sessions\/[\w-]{1,128}\/questions\/([^/?#]+)\/answer$/.exec(path)
  if (!match) return false
  try {
    const id = decodeURIComponent(match[1])
    return providerId(id) && encodeURIComponent(id) === match[1]
  } catch {
    return false
  }
}

const reads = [
  /^machine\/stats$/,
  /^workspaces\/[\w-]{1,128}\/(size|exec-tasks)$/,
  /^workspaces\/[\w-]{1,128}\/(links|media)\?limit=60(?:&before=[\w-]{1,2048})?$/,
  /^sessions\/[\w-]{1,128}\/(context|usage-limits)$/,
  /^harnesses\/[\w-]{1,128}\/accounts$/,
  /^terminals\/[A-Za-z0-9_-]{1,128}\/screen\?format=text$/,
  /^(info|navigation|projects)$/,
  /^projects\/[\w-]{1,128}\/worktrees$/,
  /^capabilities(?:\?[\w%.~+=&*-]+)?$/,
  /^composer-skills\?(?:projectId|sessionId)=[\w-]{1,128}(?:&sessionId=[\w-]{1,128})?$/,
  /^projects\/[\w-]{1,128}\/worktree-setups\/[\w-]{1,128}$/,
  /^sessions\/[\w-]{1,128}(?:\/queue)?$/,
  /^sessions\/[\w-]{1,128}\/transcript\?(?:limit|before|after)=\d+(?:&(?:limit|before|after)=\d+)*$/,
  /^sessions\/[\w-]{1,128}\/transcript\/[\w-]{1,128}\/(?:details|body)\?[\w%.~+=&*-]+$/
]
const creates = [
  /^terminals$/,
  /^sessions$/,
  /^agents\/[\w-]{1,128}\/archive$/,
  /^(workspaces|projects\/scratch)$/,
  /^projects\/[\w-]{1,128}\/worktree-setups$/,
  /^sessions\/[\w-]{1,128}\/(?:prompt|mode|connect|config|cancel|goal|read|unread)$/,
  /^sessions\/[\w-]{1,128}\/queue\/[\w-]{1,128}\/send-now$/
]
export function remoteRoute(path, method, sandbox, folders = false, restoreFrom) {
  if (restoreFrom !== undefined) {
    return (
      !sandbox &&
      !folders &&
      method === "GET" &&
      Number.isSafeInteger(restoreFrom) &&
      restoreFrom >= 0 &&
      path === "events?since=" + restoreFrom
    )
  }
  if (typeof path !== "string" || path.length > 16384 || /[\p{Cc}#\\]/u.test(path)) return false
  if (folders && !sandbox) {
    if (method === "POST" && path === "projects/from-git?background=1") return true
    if (
      (method === "GET" || method === "DELETE") &&
      /^projects\/from-git\/[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/.test(
        path
      )
    )
      return true
  }
  switch (method) {
    case "GET":
      return (
        (folders && !sandbox && directoryRead(path)) ||
        taskOperation(path, "output") ||
        treePath(path) ||
        downloadPath(path) ||
        reads.some((pattern) => pattern.test(path))
      )
    case "PUT":
      return terminalPaneRoute(path) || (path.startsWith("fs/document?") && treePath(path))
    case "POST":
      if (path === "projects" || path === "fs/mkdir") return folders && !sandbox
      if (
        !sandbox &&
        (path === "sessions/wait" || /^workspaces\/[\w-]{1,128}\/archive$/.test(path))
      )
        return true
      if (!sandbox && /^sessions\/[\w-]{1,128}\/fork$/.test(path)) return true
      if (
        sandbox &&
        (path === "workspaces" || path.startsWith("projects/") || path.startsWith("agents/"))
      )
        return false
      return (
        taskOperation(path, "stop") ||
        questionPath(path) ||
        uploadPath(path) ||
        creates.some((pattern) => pattern.test(path))
      )
    case "PATCH":
      if (!sandbox && /^workspaces\/[\w-]{1,128}$/.test(path)) return true
      if (!sandbox && /^sessions\/[\w-]{1,128}$/.test(path)) return true
      return /^sessions\/[\w-]{1,128}\/queue(?:\/[\w-]{1,128})?$/.test(path)
    case "DELETE":
      return /^sessions\/[\w-]{1,128}\/(?:queue\/[\w-]{1,128}|goal|plan-approval)$/.test(path)
    default:
      return false
  }
}
