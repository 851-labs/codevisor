import { chat, later, mirrorTranscript } from "./delivery-fixture.mjs"
import { additionalChat } from "./remote-chat-fixture.mjs"

export function exampleRelative(data, attached = false) {
  const nav = data.nav
  const [source] = nav.sessions
  const child = {
    ...source,
    id: "color-review",
    title: "Color review",
    createdBy: "agent",
    createdByAgentId: source.id,
    createdByAgentMachineId: source.serverId,
    agentSessionId: "worker",
    createdAt: later,
    sidebarState: "idle"
  }
  delete child.workspaceId
  nav.sessions.push(child)
  nav.eventCursor++
  const session = "sessions/" + child.id
  const workspace = source.workspaceId
  const writes = []
  const worker = structuredClone(data.page)
  const [input, output] = chat().detail.items
  worker.items = [
    {
      ...input,
      sessionId: child.id,
      sentByAgentId: source.id,
      sentByAgentMachineId: source.serverId,
      text: "Check the labels for contrast."
    },
    { ...output, sessionId: child.id, text: "The garden labels need stronger contrast." }
  ]
  worker.session = child
  mirrorTranscript(worker)
  const controls = { writes, worker }
  additionalChat(data, worker, "The updated labels have a contrast ratio of 7 to 1.")
  function attach(id) {
    const pane = {
      ...nav.panes[0],
      id,
      workspaceId: workspace,
      title: "Chat",
      resourceKind: "session",
      resourceId: child.id,
      createdAt: later
    }
    nav.panes.push(pane)
    child.workspaceId = workspace
    nav.eventCursor++
    return pane
  }
  if (attached) attach("worker-tab")
  const get = data.get
  data.get = async (path) => {
    if (path === session) {
      const page = structuredClone(worker)
      page.eventCursor = nav.eventCursor
      return page
    }
    if (path === session + "/queue") return structuredClone(data.queue)
    return get(path)
  }
  data.agentChange = (method, route, body) => {
    writes.push({ method, route, body })
    if (controls.reject) return { value: {}, status: 409 }
    let value
    if (
      method === "PUT" &&
      route === "workspaces/" + workspace + "/panes/" + body.id &&
      body.resourceId === child.id
    ) {
      value = attach(body.id)
    } else if (method === "PATCH" && route === session) {
      child.title = body.title
      nav.eventCursor++
      value = child
    } else if (method === "POST" && route === "agents/" + child.id + "/archive") {
      child.archivedAt = later
      child.isArchived = true
      nav.panes = nav.panes.filter((p) => p.resourceId !== child.id)
      nav.eventCursor++
      value = { agentId: child.id, archived: true }
    } else return { status: 404, value: {} }
    const reply = { value: structuredClone(value), status: 200 }
    controls.after?.(reply)
    return reply
  }
  return { source, child, controls, attach, writes, workspace }
}
