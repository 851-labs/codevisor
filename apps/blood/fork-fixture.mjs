import { later, mirrorTranscript, sessionId } from "./delivery-fixture.mjs"
import { managedServer } from "./mac/managed-fixture.mjs"

export const forkId = "45a414d8-d982-4982-baae-26201a1d3826"
const workspaceId = "13d20e1b-62bf-4dbd-9427-aa7c57c60720"
export const endpoint = "POST /v1/sessions/" + sessionId + "/fork"

export function createFork(navigation, detail) {
  const copy = structuredClone(detail)
  const session = {
    ...copy.session,
    id: forkId,
    createdBy: "user",
    workspaceId,
    createdAt: later,
    agentSessionId: "new-thread",
    forkedFromAgentId: detail.session.id,
    forkedFromAgentMachineId: detail.session.serverId,
    title: detail.session.title + " (fork)"
  }
  copy.session = structuredClone(session)
  copy.eventCursor = 1
  for (const item of copy.items) {
    item.id = "copy-" + item.id
    item.sessionId = forkId
  }
  copy.items.push({
    id: "marker",
    sessionId: forkId,
    sequence: 3,
    createdAt: later,
    updatedAt: later,
    text: "Forked from " + detail.session.title,
    isGenerating: false,
    hasDetails: false,
    role: "user",
    origin: "fork",
    revision: 1
  })
  mirrorTranscript(copy)
  const workspace = {
    ...navigation.workspaces[0],
    id: workspaceId,
    mainSessionId: forkId,
    createdAt: later,
    name: session.title,
    handle: "workspace-fork"
  }
  const pane = {
    ...navigation.panes[0],
    id: forkId,
    resourceId: forkId,
    workspaceId,
    createdAt: later,
    title: session.title
  }
  navigation.sessions.push(session)
  navigation.workspaces.push(workspace)
  navigation.panes.push(pane)
  navigation.eventCursor++
  const result = { status: 201, body: structuredClone(session) }
  return { result, session, pane, workspace, copy }
}

export async function forkServer(t, change) {
  const routes = {}
  const server = await managedServer(t, { routes })
  const { detail, pages } = server
  const navigation = pages.get("/v1/navigation")
  detail.skills = { invocationPrefix: "$", skills: [], commands: ["fork"] }
  const writes = []
  const path = "/v1/sessions/" + forkId
  routes[endpoint] = (body) => {
    writes.push(body)
    const { result, session, pane, workspace, copy } = createFork(navigation, detail)
    pages.set(path, copy)
    pages.set(path + "/queue", [])
    change?.({ result, session, pane, workspace, copy, navigation })
    return result
  }
  routes["POST " + path + "/prompt"] = (body) => {
    server.prompts.push(body)
    return {
      status: 202,
      body: { accepted: true, sessionId: forkId, queueItemId: body.messageId, delivered: "sent" }
    }
  }
  return { ...server, navigation, writes }
}
