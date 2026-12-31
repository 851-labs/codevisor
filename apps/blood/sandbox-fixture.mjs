import assert from "node:assert/strict"

import { createdAt, serverId } from "./launch-fixture.mjs"
import { fixture, prepared, choice } from "./machine-reader-fixture.mjs"

export const studioId = "48a1e700-3605-4741-8fca-e7bdaa890027"

export function studioRemote(f, provider = "daytona") {
  const { context, data, pair, account } = f
  const onMac = provider === "apple-container"
  const origin = { provider, ownerDeviceId: onMac ? context.info.cloudDeviceId : "codevisor-cloud" }
  const item = {
    projectId: "source-project",
    remoteProjectId: "project",
    workspaceId: studioId,
    createdAt,
    provider,
    profileId: "lakes",
    name: "Design Mac",
    state: "ready",
    id: "sandbox-studio",
    machineId: serverId,
    deviceId: pair.peer.deviceId,
    createdOn: onMac ? context.info.id : "codevisor-cloud"
  }
  pair.peer.ephemeral = origin
  const base = { serverId, projectId: item.remoteProjectId, createdAt }
  const checkout = { ...base, id: "check", path: data.path }
  const workspace = {
    ...base,
    id: item.workspaceId,
    name: item.name,
    isArchived: false,
    handle: "design-mac",
    defaultCheckoutId: checkout.id,
    rootDirectory: data.path,
    labels: { "codevisor-sandbox": item.id }
  }
  data.nav.workspaces.push(workspace)
  data.nav.checkouts.push(checkout)
  const create = async ({ session }) => {
    if (workspace.mainSessionId) return
    workspace.defaultCheckoutId = session.checkoutId
    workspace.rootDirectory = session.cwd
    workspace.mainSessionId = session.id
    workspace.name = session.title
  }
  data.create = create
  const boxes = [item]
  const cloud = async (op, fields) => {
    if (op === "machineKeys")
      return structuredClone({ ...account, machines: account.machines.filter((m) => !m.ephemeral) })
    if (op === "sandboxKeys") return structuredClone(account)
    return context.cloud(op, fields)
  }
  return { boxes, workspace, checkout, item, origin, create, cloud }
}

export async function studio(t, provider) {
  let room
  const f = await fixture(t, (main, machines) => {
    room = studioRemote(main, provider)
    machines[1].ephemeral = room.origin
    return {
      cloud: room.cloud,
      async checkedRead(path) {
        if (path === "sandboxes") return structuredClone(room.boxes)
        assert.equal(path, "machines")
        return { machines: structuredClone(machines) }
      }
    }
  })
  async function open() {
    const { machine_page: page } = await f.join()
    const relay = await prepared(f.next, page.key)
    const fields = {
      ...choice,
      text: "Prepare a drawing.",
      ticket: page.launch,
      effort: "high",
      retry: false,
      files: []
    }
    const launch = (edits = {}) => relay("@launch:" + JSON.stringify({ ...fields, ...edits }))
    return { page, relay, fields, launch }
  }
  return { ...f, ...room, open }
}
