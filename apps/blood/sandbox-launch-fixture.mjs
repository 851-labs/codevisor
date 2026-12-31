import assert from "node:assert/strict"

import { createdAt } from "./launch-fixture.mjs"
import { fixture } from "./machine-reader-fixture.mjs"
import { studioRemote } from "./sandbox-fixture.mjs"
import { sessionWriter } from "./worktree-http.mjs"

export function sandboxSetup(f, provider = "daytona") {
  const studio = studioRemote(f, provider)
  const { item, cloud: personal, origin, boxes } = studio
  const { info, signal } = f.context
  boxes.length = 0
  const folder = {
    id: "local-place",
    createdAt,
    folderPath: "/studio",
    isGitRepository: true,
    serverId: info.id,
    projectId: item.projectId
  }
  const project = {
    id: folder.projectId,
    createdAt,
    origin: "codevisor",
    name: "Lake Studio",
    repoKey: "example.test/office/sketch",
    repoUrl: "https://example.test/office/sketch.git",
    locations: [folder]
  }
  const local = { projects: [project], workspaces: [], checkouts: [], sessions: [], panes: [] }
  const profile = {
    id: item.profileId,
    provider,
    accountId: "private-provider-account",
    name: "Design Lab",
    values: { image: "private-provider-image", capacity: 4 },
    createdAt
  }
  const available = { profileId: profile.id }
  const consent = { userId: f.account.userId, agreed: true, statementVersion: 1 }
  const listing = new Map([
    ["navigation", local],
    ["sandboxes", boxes],
    ["sandbox-profiles", { profiles: [profile] }],
    ["sandbox-profiles/availability", { profiles: [available] }]
  ])
  const writes = []
  const mode = {}
  const cloud = async (op, fields) =>
    op === "sandboxConsent" ? structuredClone(consent) : personal(op, fields)
  function create(body) {
    const record = {
      ...body,
      provider,
      name: profile.name,
      accountId: profile.accountId,
      state: "creating",
      createdAt,
      createdOn: item.createdOn
    }
    boxes.push(record)
    return record
  }
  function complete() {
    const record = boxes[0]
    for (const key of ["machineId", "deviceId", "remoteProjectId", "workspaceId"])
      record[key] = item[key]
    record.state = "ready"
    studio.workspace.labels["codevisor-sandbox"] = record.id
  }
  async function send(path, options) {
    const body = JSON.parse(options.body)
    assert.equal(path, "sandboxes")
    assert.equal(options.method, "POST")
    writes.push(body)
    const result = mode.absent ? {} : create(body)
    if (mode.lost) throw new Error("unavailable")
    const status = mode.status ?? (origin.ownerDeviceId === "codevisor-cloud" ? 201 : 202)
    return Response.json(result, { status })
  }
  const write = sessionWriter(
    true,
    { signal },
    async () => {},
    async () => {
      throw new Error("unexpected read")
    },
    send
  )
  return {
    studio,
    profile,
    folder,
    project,
    navigation: local,
    available,
    consent,
    listing,
    writes,
    mode,
    cloud,
    create,
    complete,
    write
  }
}

export async function setup(t, provider) {
  let model
  const f = await fixture(t, (main, machines) => {
    model = sandboxSetup(main, provider)
    machines[1].ephemeral = model.studio.origin
    model.listing.set("machines", { machines })
    return {
      cloud: model.cloud,
      write: model.write,
      checkedRead: async (path) => {
        assert.ok(model.listing.has(path), path)
        return structuredClone(model.listing.get(path))
      }
    }
  })
  const options = () => f.next("@sandbox-profiles:source-project:codex")
  const start = (key) => f.next("@sandbox-start:" + key)
  const check = (reply) => f.next("@sandbox-check:" + reply.sandbox_ticket)
  async function select() {
    const result = await options()
    assert.equal(result.ok, true)
    assert.equal(result.sandbox_status, "profiles")
    assert.equal(result.machine_choices.length, 1)
    return result.machine_choices[0]
  }
  return { ...f, ...model, options, select, start, check }
}
