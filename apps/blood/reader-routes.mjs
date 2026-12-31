import { activityTarget } from "./activity.mjs"
import { botLogRoute } from "./bot-log-reader.mjs"
import { historyRoute } from "./chat-history.mjs"
import { reviewRoute } from "./git-review.mjs"
import { idleTarget } from "./idle-chat.mjs"
import { inspectorRoute } from "./inspector-activity.mjs"
import { pluginRoute } from "./plugin-launch.mjs"
import { projectRoute } from "./project-packets.mjs"
import { treeInfo, treeRead } from "./remote-tree.mjs"
import { sandboxRoute } from "./sandbox-request.mjs"
import { savedBrowserRoute } from "./saved-browser.mjs"
import { workspaceLinkRoute } from "./workspace-links.mjs"
import { workspaceMediaRoute } from "./workspace-media.mjs"

export function botJumpRoute(route) {
  return (
    typeof route === "string" &&
    /^@bot-jump:[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/.test(route)
  )
}

export function activityRoute(route) {
  if (!route.startsWith("work:") || route.length > 361) return false
  try {
    activityTarget(route)
    return true
  } catch {
    return false
  }
}

export function openRoute(route) {
  return (
    /^@sidebar(?::(?:alerts|bots))?$/.test(route) ||
    reviewRoute(route) ||
    projectRoute(route) ||
    botLogRoute(route) !== undefined ||
    /^@subagent:[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/.test(route) ||
    pluginRoute(route) !== undefined ||
    inspectorRoute(route) ||
    savedBrowserRoute(route) ||
    workspaceLinkRoute(route) ||
    workspaceMediaRoute(route) ||
    /^@terminal(?:-refresh|-compose|-keys|-plan|-create)?:[a-zA-Z0-9_-]{1,128}$/.test(route) ||
    /^@skills:[a-z0-9_-]{1,128}:[a-f0-9-]{36}$/i.test(route) ||
    /^@opening-skills:[a-f0-9-]{36}$/.test(route) ||
    idleTarget(route) !== undefined ||
    route === "@bots" ||
    route === "@bot-choices" ||
    route === "@bot-portraits" ||
    botJumpRoute(route) ||
    /^bot-history:bot:[a-z0-9_-]{1,128}:[a-f0-9-]{36}$/i.test(route) ||
    /^bot:[a-z0-9_-]{1,128}(?::[a-z0-9_-]{1,128}(?::[1-9]\d{0,15})?)?$/i.test(route) ||
    route === "@machines" ||
    sandboxRoute(route) ||
    treeRead(route) ||
    treeInfo(route) ||
    /^@join:[a-f0-9-]{36}$/.test(route) ||
    route === "@models" ||
    route === "@models-refresh" ||
    (route.startsWith("@parameters:") && Buffer.byteLength(route) <= 4096) ||
    route === "@harnesses" ||
    route === "@updates" ||
    route === "@server-preferences" ||
    route === "@settings-projects" ||
    route === "@harness-refresh" ||
    historyRoute(route) !== undefined ||
    activityRoute(route) ||
    /^(?:(?:file|tree|preview|archive):)?[a-z0-9_-]{1,128}$/i.test(route) ||
    /^(?:info|links|media):(?:tree:\d{1,4}|bot:[a-z0-9_-]{1,128}(?::[a-z0-9_-]{1,128})?)$/i.test(
      route
    )
  )
}

export const changeCallbacks = {
  "@directory": "directory",
  "@call": "call",
  "@relative": "relative",
  "@selection": "selection",
  "@defaults": "defaults",
  "@draft": "draft",
  "@toggle": "toggle",
  "@pin": "pin",
  "@section": "section",
  "@project-star": "star",
  "@rename": "rename",
  "@attention": "attention",
  "@bot-read": "botRead",
  "@archive": "archive",
  "@favorite": "favorite"
}
