import { validId } from "./records.mjs"
import { validCloneFolder } from "./settings-clone.mjs"
import { baseBranch } from "./settings-projects.mjs"
import { storageId } from "./settings-storage.mjs"

const reads = new Set(["info", "navigation", "storage", "projects/clone-settings", "fs/list"])

export function remoteProjectStatus(method, path, content) {
  if (typeof path !== "string" || path.length > 256) return undefined
  const [root, id] = path.split("/")
  const project = root === "projects" && validId(id) && id !== "clone-settings"
  if (method === "GET" && content === undefined) {
    if (reads.has(path) || (project && path === "projects/" + id + "/git/branches")) return 200
    return undefined
  }
  if (method === "DELETE" && path === "storage/move" && content === undefined) return 200
  if (typeof content !== "string" || content.length > 16384) return undefined
  try {
    const payload = JSON.parse(content)
    if (method === "PATCH" && project && path === "projects/" + id) {
      const { remote, branch } = payload.worktreeBase
      if (
        branch !== "HEAD" &&
        baseBranch({ remote, branch }) &&
        content === JSON.stringify({ worktreeBase: { remote, branch } })
      )
        return 200
    }
    if (method === "PUT" && path === "storage") {
      const { diskId } = payload
      if (storageId(diskId) && content === JSON.stringify({ diskId })) return 200
    }
    if (method === "PUT" && path === "projects/clone-settings") {
      const { baseFolder } = payload
      if (validCloneFolder(baseFolder) && content === JSON.stringify({ baseFolder })) return 200
    }
  } catch {
    return undefined
  }
  return undefined
}
