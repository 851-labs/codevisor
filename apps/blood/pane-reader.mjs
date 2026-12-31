import { gitReview } from "./git-review.mjs"
import { pluginTabs } from "./plugin-tabs.mjs"
import { terminalScreens } from "./terminal-screens.mjs"

export function workspacePanes(context, get, write, socket, managed) {
  const review = gitReview(context.inspector, context.info, get)
  const terminal = terminalScreens(context, get, write, socket)
  const plugins =
    managed && process.platform === "darwin" && pluginTabs(context, get, write, socket.port)
  return (route) => {
    if (route.startsWith("@terminal")) return terminal(route)
    if (route.startsWith("review:")) return review(route)
    if (plugins && route.startsWith("@plugin-")) return plugins(route)
    return undefined
  }
}
