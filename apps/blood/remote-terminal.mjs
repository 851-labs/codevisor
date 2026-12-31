import { posix } from "node:path"

import { validId } from "./records.mjs"
import { terminalKey } from "./terminal-screens.mjs"

const newPane =
  /^workspaces\/([A-Za-z0-9_-]{1,128})\/panes\/([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/

export function terminalPaneRoute(path) {
  return newPane.test(path)
}

export function terminalMutation(path, options, sandbox) {
  try {
    if (typeof options.body !== "string" || options.body.length > 32768) return false
    const body = JSON.parse(options.body)
    if (!body || typeof body !== "object" || Array.isArray(body)) return false
    if (path === "terminals") {
      const { sessionId, cwd, cols, rows, attachOnly } = body
      return (
        options.method === "POST" &&
        terminalKey(sessionId) &&
        (attachOnly === true || !Object.hasOwn(body, "attachOnly")) &&
        Object.keys(body).length === (attachOnly ? 5 : 4) &&
        typeof cwd === "string" &&
        cwd.length > 1 &&
        cwd.isWellFormed() &&
        !/[\p{Cc}]/u.test(cwd) &&
        cwd.startsWith("/") &&
        posix.resolve(cwd) === cwd &&
        Number.isInteger(cols) &&
        cols > 0 &&
        cols <= 2048 &&
        Number.isInteger(rows) &&
        rows > 0 &&
        rows <= 1024
      )
    }
    const parts = newPane.exec(path)
    return (
      !!parts &&
      options.method === "PUT" &&
      (!sandbox || parts[1] === sandbox.workspaceId) &&
      Object.keys(body).length === 7 &&
      body.id === parts[2] &&
      body.providerId === "codevisor" &&
      body.title === "Terminal" &&
      body.resourceKind === "terminal" &&
      body.paneType === "terminal" &&
      validId(body.checkoutId) &&
      terminalKey(body.resourceId) &&
      body.resourceId.slice(36) === ":" + body.id.toUpperCase()
    )
  } catch {
    return false
  }
}
