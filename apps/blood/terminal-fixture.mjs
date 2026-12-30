import { createdAt } from "./delivery-fixture.mjs"
import { localServer } from "./local-server-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"
import { managedClient, worktree } from "./worktree.mjs"

const attach = "POST /v1/terminals"
const read = "GET /v1/terminals/runtime/screen?format=text"

export async function setup(t, { mode = "interactive", pane = {}, initialize } = {}) {
  const routes = {}
  const portable = process.platform === "win32"
  const server = await (portable ? localServer : managedServer)(t, { routes })
  const navigation = server.pages.get("/v1/navigation")
  const tab = {
    id: "shell",
    paneType: "terminal",
    workspaceId: "workspace",
    providerId: "codevisor",
    resourceKind: "terminal",
    resourceId: "shell-session",
    title: "Build",
    position: "z",
    createdAt,
    ...pane
  }
  navigation.panes.push(tab)
  initialize?.(navigation, tab)
  const runtime = {
    terminalId: "runtime",
    websocketPath: "/v1/terminals/runtime/socket",
    nextOutputSeq: 0
  }
  const screen = { format: "text", screen: "Codevisor\n$ npm test\n" }
  const writes = []
  routes[attach] = (body) => {
    writes.push(body)
    return { status: 201, body: runtime }
  }
  routes[read] = () => ({ status: 200, body: screen })
  let client
  if (portable) client = await worktree(server.root, { live: mode === "interactive" })
  else client = await managedClient(server.home, mode)
  t.after(() => client.close())
  const view = client.snapshot.workspaces
    .find((w) => w.id === "workspace")
    .tabs.find((item) => item.id === "terminal:" + tab.id)
  const calls = () =>
    server.requests.filter((req) => req.includes("/terminals") || !req.startsWith("GET "))
  return {
    client,
    navigation,
    tab,
    root: server.root,
    open: client.open,
    screen,
    runtime,
    writes,
    routes,
    calls,
    view
  }
}
