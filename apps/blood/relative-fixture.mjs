import { later, sessionId } from "./delivery-fixture.mjs"
import { activityServer } from "./inspector-activity-fixture.mjs"

export async function relativeServer(t) {
  const server = await activityServer(t)
  const { navigation, pages, routes, child } = server
  const original = navigation.panes.pop()
  const detail = pages.get("/v1/sessions/" + child.id)
  delete child.workspaceId
  child.sidebarState = "idle"
  detail.session = structuredClone(child)
  const sent = []
  const controls = { sent }

  function attach(id) {
    const pane = { ...original, id, createdAt: later }
    navigation.panes.push(pane)
    child.workspaceId = pane.workspaceId
    detail.session.workspaceId = pane.workspaceId
    navigation.eventCursor++
    return pane
  }

  Object.setPrototypeOf(
    routes,
    new Proxy(Object.prototype, {
      get(object, key) {
        if (typeof key !== "string" || !key.startsWith("PUT /v1/workspaces/workspace/panes/"))
          return object[key]
        return (body) => {
          sent.push({ path: key, body })
          if (controls.reject) return { status: 409, body: {} }
          if (typeof body.title !== "string") return { status: 400, body: {} }
          const pane = attach(body.id)
          pane.title = body.title
          const receipt = { ...pane }
          controls.afterSave?.(pane, receipt)
          return { status: 200, body: receipt }
        }
      }
    })
  )

  routes["PATCH /v1/sessions/" + child.id] = (body) => {
    sent.push({ path: "rename", body })
    child.title = body.title
    detail.session.title = body.title
    navigation.eventCursor++
    return { status: 200, body: child }
  }
  routes["POST /v1/agents/" + child.id + "/archive"] = (body) => {
    sent.push({ path: "archive", body })
    navigation.panes = navigation.panes.filter((p) => p.resourceId !== child.id)
    child.isArchived = true
    child.archivedAt = later
    navigation.eventCursor++
    return { status: 200, body: { agentId: child.id, archived: true } }
  }
  return { ...server, controls, attach, detail, source: sessionId }
}
