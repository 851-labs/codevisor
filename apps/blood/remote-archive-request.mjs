import { isDeepStrictEqual } from "node:util"

import { validId } from "./records.mjs"

export function archiveMutation(method, path, body) {
  if (method === "PATCH" && /^workspaces\/[\w-]{1,128}$/.test(path))
    return isDeepStrictEqual(body, { isArchived: false })
  if (method !== "POST") return false
  if (/^workspaces\/[\w-]{1,128}\/archive$/.test(path)) return isDeepStrictEqual(body, {})
  if (path !== "sessions/wait" || !Array.isArray(body?.ids)) return false
  const [id] = body.ids
  return validId(id) && isDeepStrictEqual(body, { ids: [id], until: ["idle"], timeoutMs: 0 })
}
