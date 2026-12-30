import { mergeSyncEntries } from "../../../packages/sync/src/entries.ts"
import { managedClient } from "../worktree.mjs"
import { managedServer } from "./managed-fixture.mjs"

export const projects = [
  "00000000-0000-4000-b000-000000000001",
  "00000000-0000-4000-b000-000000000002",
  "00000000-0000-4000-b000-000000000003"
]
export const later = "section:01bc3002-12dc-40c8-9ec3-314ace3d3010"
export const hidden = "33333333-2222-4111-a001-0123456789AB"

export function entry(key, value, wallMs = 1) {
  return { key, value, timestamp: { wallMs, counter: 0, deviceId: "phone" } }
}

export async function sidebarServer(t) {
  const routes = {}
  const server = await managedServer(t, { routes })
  const { pages, home } = server
  const navigation = pages.get("/v1/navigation")
  const [first, second, third] = projects
  const [workspace] = navigation.workspaces
  const writes = []
  const preferences = {
    namespace: "client-preferences",
    entries: [
      entry("sidebar.pinnedWorkspaces", [third.toUpperCase(), hidden, first.toUpperCase()]),
      entry("sidebar.grouping", "project")
    ]
  }
  const sections = {
    namespace: "workspace-sections",
    entries: [
      entry(later, { name: "Up next", position: "6000000000001" }),
      entry("member:" + second, { section: later.slice(8) })
    ]
  }
  const state = {
    server,
    routes,
    preferences,
    sections,
    navigation,
    writes,
    status: 200,
    save: true,
    launch
  }

  for (const item of [
    navigation,
    ...navigation.checkouts,
    ...navigation.sessions,
    ...navigation.panes,
    server.detail.session
  ])
    if (item?.workspaceId === "workspace") item.workspaceId = first
  workspace.id = first
  workspace.name = "Release checklist"
  workspace.sidebarPosition = "2000000000008"
  workspace.sidebarOrderRevision = 3
  for (const [id, name, rank] of [
    [second, "New user tour", "5000000000008"],
    [third, "Update the guide", "8000000000008"]
  ]) {
    navigation.workspaces.push({
      ...workspace,
      id,
      name,
      handle: id,
      mainSessionId: null,
      defaultCheckoutId: null,
      sidebarPosition: rank
    })
  }
  for (const doc of [preferences, sections]) {
    const path = "/v1/sync/" + doc.namespace
    pages.set(path, doc)
    routes["PUT " + path] = (body) => {
      writes.push({ path, body })
      const { merged } = mergeSyncEntries(doc.entries, body.entries)
      if (state.save) doc.entries = merged
      state.afterWrite?.(doc)
      if (state.disconnect) return { disconnect: true }
      return { status: state.status, body: state.response ?? { ...doc, entries: merged } }
    }
  }
  for (const item of navigation.workspaces) {
    const path = "/v1/workspaces/" + item.id
    routes["PATCH " + path] = (body) => {
      writes.push({ path, body })
      const next = {
        ...item,
        sidebarPosition: body.sidebarOrder.position,
        sidebarOrderRevision: item.sidebarOrderRevision + 1
      }
      if (state.save) Object.assign(item, next)
      state.afterWrite?.(item)
      if (state.disconnect) return { disconnect: true }
      return { status: state.status, body: state.response ?? next }
    }
  }
  routes["GET /v1/events/cursor"] = () => ({
    status: 200,
    body: { cursor: navigation.eventCursor }
  })

  async function launch(mode = "interactive") {
    const client = await managedClient(home, mode)
    t.after(() => client.close())
    const view = client.snapshot
    let revision = view.section_revision
    async function section(action, values = {}) {
      const args = { revision, action, key: "", workspace: "", title: "", anchor: "", ...values }
      return update(await client.section("@section:" + JSON.stringify(args)))
    }
    async function pin(id, pinned, placement) {
      const args = placement
        ? { id, pinned, revision, anchor: "", action: "assign", ...placement }
        : { id, pinned }
      return update(await client.pin("@pin:" + JSON.stringify(args)))
    }
    function update(reply) {
      if (reply.ok && reply.layout) revision = reply.layout.revision
      return reply
    }
    async function poll() {
      let reply
      do {
        reply = await client.open("@sidebar")
        if (reply.waiting) await new Promise((resolve) => setImmediate(resolve))
      } while (reply.waiting)
      return update(reply)
    }
    return { client, view, section, pin, poll }
  }
  return state
}
