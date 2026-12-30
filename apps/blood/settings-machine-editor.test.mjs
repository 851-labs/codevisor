import assert from "node:assert/strict"
import { test } from "node:test"

import { machinesPanel } from "./settings-machines.mjs"
import { click, line, load, open, rejected } from "./settings-service-fixture.mjs"
import { settingsService } from "./settings-service.mjs"

const seen = "2026-01-01T00:00:00.000Z"
const privateIds = /account-owner|device-|server-|instance-home|private-error/i

function fixture() {
  const info = {
    kind: "local",
    id: "server-home",
    machineId: "instance-home",
    cloudDeviceId: "device-home",
    platform: "darwin",
    icon: "macstudio"
  }
  const home = {
    deviceId: info.cloudDeviceId,
    serverId: info.id,
    name: "Studio",
    online: true,
    lastSeenAt: seen
  }
  const peer = {
    deviceId: "device-build",
    serverId: "server-build",
    name: "Build Box",
    reportedIcon: "server.rack",
    online: false,
    lastSeenAt: seen
  }
  const state = {
    server: { ...info },
    roster: [
      { id: info.id, name: home.name, online: true, isCurrent: true },
      { id: peer.serverId, name: peer.name, online: false, isCurrent: false }
    ],
    account: { userId: "account-owner", machines: [home, peer] },
    reads: [],
    calls: [],
    refreshes: 0,
    update: ({ deviceId, changes }) => {
      const machine = state.account.machines.find((item) => item.deviceId === deviceId)
      Object.assign(machine, changes)
      return { ok: true }
    }
  }
  const api = {
    info,
    async get(path) {
      state.reads.push(path)
      if (path === "info") return state.server
      if (path === "machines") return { machines: state.roster }
      throw new Error("Unexpected local read")
    },
    async cloud(operation, fields) {
      state.calls.push([operation, fields])
      if (operation === "machines") return state.account
      if (operation === "updateMachine") return state.update(fields)
      throw new Error("Unexpected Cloud action")
    },
    write() {
      assert.fail("Unexpected local write")
    },
    refresh() {
      state.refreshes++
    }
  }
  return { api, state, home, peer }
}

function row(page, title) {
  return page.groups.flatMap((group) => group.rows).find((item) => item.title === title)
}

function action(item, title) {
  return item.actions?.find((button) => button.title === title)
}

async function details(api, name = "Build Box") {
  const list = await machinesPanel(api)
  return action(row(list, name), "Details").run({})
}

async function edit(api, name) {
  return action(await details(api, name), "Edit…").run({})
}

test("the settings service only writes a reviewed, confirmed change to the offline peer", async () => {
  const { api, state } = fixture()
  const service = settingsService({ machines: machinesPanel }, api)
  const list = await load(service, { ...open, tab: "machines" })
  assert.equal(list.watch_ms, 10000)
  const peer = row(list, "Build Box")
  assert.equal(peer.value, "Offline")
  const page = await load(service, click(list, action(peer, "Details").id))
  assert.deepEqual(state.calls, [])
  const form = await load(service, click(page, action(page, "Edit…").id))
  assert.equal(form.fields[0].value, "Build Box")
  assert.equal(row(form, "Icon").symbol, "server.rack")
  const fields = [{ key: "name", value: "  Ada’s Mac 🛠️  " }]
  const picker = await load(
    service,
    click(form, action(row(form, "Icon"), "Choose…").id, { fields })
  )
  const lab = row(picker, "Lab")
  const draft = await load(service, click(picker, action(lab, "Choose").id))
  assert.deepEqual(draft.fields[0].value, fields[0].value)
  const reviewPage = await load(service, click(draft, action(draft, "Review").id))
  const saveAction = action(reviewPage, "Save")
  assert.match(saveAction.confirm, /Ada’s Mac 🛠️/)
  assert.match(saveAction.confirm, /Lab/)
  assert.deepEqual(service(line(click(reviewPage, saveAction.id))), rejected)
  assert.deepEqual(state.calls, [["machines", {}]])
  const receipt = await load(service, click(reviewPage, saveAction.id, { confirmed: true }))
  assert.equal(row(receipt, "Ada’s Mac 🛠️").symbol, "flask")
  assert.doesNotMatch(JSON.stringify([page, form, picker, draft, reviewPage, receipt]), privateIds)
  assert.deepEqual(state.calls, [
    ["machines", {}],
    ["machines", {}],
    [
      "updateMachine",
      {
        userId: "account-owner",
        deviceId: "device-build",
        changes: { name: "Ada’s Mac 🛠️", icon: "flask" }
      }
    ],
    ["machines", {}]
  ])
  assert.equal(state.refreshes, 1)
})

function choose(form, title, name = form.fields[0].value) {
  const picker = action(row(form, "Icon"), "Choose…").run({ name })
  return action(row(picker, title), "Choose").run({})
}

function review(form, name = form.fields[0].value) {
  return action(form, "Review").run({ name })
}

function save(form, name) {
  return action(review(form, name), "Save").change({
    userId: "other",
    deviceId: "other",
    name: "other",
    icon: "globe"
  })
}

function updates(state) {
  return state.calls
    .filter(([operation]) => operation === "updateMachine")
    .map(([, fields]) => fields)
}

test("read-only, worktree and unlinked panels never offer the Cloud editor", async () => {
  for (const disable of [
    (api) => delete api.write,
    (api) => delete api.cloud,
    (api) => delete api.info.cloudDeviceId
  ]) {
    const { api, state } = fixture()
    disable(api)
    for (const name of ["Studio", "Build Box"]) {
      const page = await details(api, name)
      assert.equal(page.actions, undefined)
    }
    assert.deepEqual(state.calls, [])
  }
})

test("local refresh, observation, details and LAN controls need no personal account", async () => {
  const { api, state } = fixture()
  const initial = await machinesPanel(api)
  assert.equal(await initial.observe(), undefined)
  state.roster[1].online = true
  const changed = await initial.observe()
  const refreshed = await action(changed, "Refresh").run({})
  const peer = row(refreshed, "Build Box")
  assert.match(action(peer, "Disconnect").confirm, /Build Box/)
  assert.equal(row(refreshed, "Connect over LAN").actions.length, 2)
  const page = await action(peer, "Details").run({})
  assert.equal(page.observe, undefined)
  assert.deepEqual(state.calls, [])
  assert.deepEqual(state.reads, Array(4).fill("machines"))
})

test("local edits use the Cloud name and device identity, retaining the reported Mac icon", async () => {
  const { api, state, home } = fixture()
  delete home.serverId
  home.name = "My Mac"
  const form = await edit(api, "Studio")
  assert.equal(form.fields[0].value, "My Mac")
  assert.equal(row(form, "Icon").value, "Mac Studio")
  const receipt = await save(form, "  My Mac.local  ")
  assert.equal(row(receipt, "My Mac.local").symbol, "macstudio")
  assert.deepEqual(updates(state), [
    { userId: "account-owner", deviceId: "device-home", changes: { name: "My Mac.local" } }
  ])
  assert.deepEqual(state.reads, ["machines", "info", "machines", "info", "machines"])
  assert.equal(row(await receipt.back(), "Build Box").value, "Offline")
})

test("a cloud-prefixed offline peer can change just its icon using Swift choices", async () => {
  const { api, state, peer } = fixture()
  delete peer.serverId
  state.roster[1].id = "cloud:device-build"
  peer.icon = "cloud.fill"
  const form = await edit(api)
  assert.equal(row(form, "Icon").symbol, "cloud")
  const picker = action(row(form, "Icon"), "Choose…").run({ name: "New" })
  assert.equal(row(picker, "Cloud").value, "Selected")
  assert.equal(picker.back().fields[0].value, "New")
  assert.equal(picker.groups[0].rows.length, 15)
  const draft = choose(form, "Network Storage")
  const receipt = await save(draft)
  assert.equal(row(receipt, "Build Box").symbol, "externaldrive.connected.to.line.below")
  assert.deepEqual(updates(state), [
    {
      userId: "account-owner",
      deviceId: "device-build",
      changes: { icon: "externaldrive.connected.to.line.below" }
    }
  ])
})

test("a rename never stores a shown, unknown or reselected icon", async () => {
  for (const [icon, reportedIcon, label] of [
    ["cloud.fill", "cpu", "Cloud"],
    ["macpro.gen3", "flask", "Mac Pro"],
    ["future.icon", "cpu", "Chip"],
    [undefined, undefined, "iMac"]
  ]) {
    const { api, state, peer } = fixture()
    Object.assign(peer, { icon, reportedIcon })
    const form = await edit(api)
    assert.equal(row(form, "Icon").value, label)
    const restored = choose(choose(form, "Home"), label)
    const unchanged = review(restored, "  Build Box  ")
    assert.equal(action(unchanged, "Save"), undefined)
    assert.match(unchanged.note, /No changes/)
    await save(restored, "Renamed")
    assert.deepEqual(updates(state)[0].changes, { name: "Renamed" })
  }
})

test("blank, multiline and overlong names cannot be saved even with an icon change", async () => {
  const { api, state } = fixture()
  const form = choose(await edit(api), "PC")
  const limit = "🧑".repeat(60)
  for (const name of [" \t ", "Bad\nName", limit + "x", "Build\u202eBox", "device-build"]) {
    const invalid = review(form, name)
    assert.equal(action(invalid, "Save"), undefined)
    assert.match(invalid.note, /name/)
    assert.doesNotMatch(JSON.stringify(invalid), privateIds)
  }
  assert.equal(review(form, limit + "x").fields[0].value, limit + "x")
  const draft = review(form, "  " + limit + "  ").back()
  assert.equal(draft.fields[0].value, limit)
  assert.equal(row(draft, "Icon").symbol, "pc")
  assert.equal(action(draft, "Cancel").run({}).title, "Machine Details")
  assert.deepEqual(state.calls, [["machines", {}]])
})

test("an unavailable account or ambiguous Cloud identity leaves local details usable", async () => {
  for (const arrange of [
    ({ api }) => {
      api.cloud = async () => {
        throw new Error("private-error")
      }
    },
    ({ state }) => {
      state.account = { ok: false }
    },
    ({ state }) => {
      state.account = { userId: null, machines: [] }
    },
    ({ state }) => {
      state.account.machines = []
    },
    ({ home }) => {
      home.deviceId = "other"
    },
    ({ peer }) => {
      peer.serverId = "other"
    },
    ({ peer }) => {
      peer.name = "account-owner"
    },
    ({ peer }) => {
      peer.name = "My DEVICE-BUILD"
    },
    ({ peer }) => {
      peer.name = "instance-home"
    },
    ({ peer }) => {
      peer.ephemeral = {}
    },
    ({ state, peer }) => {
      state.account.machines.push({ ...peer, deviceId: "other" })
    },
    ({ state, peer }) => {
      state.account.machines.push({ ...peer, deviceId: "DEVICE-BUILD", serverId: "other" })
    },
    ({ state, home }) => {
      state.account.machines.push({ ...home, deviceId: "other", serverId: "SERVER-HOME" })
    }
  ]) {
    const context = fixture()
    arrange(context)
    const problem = await edit(context.api)
    assert.equal(problem.fields, undefined)
    assert.match(problem.note, /verify/)
    assert.doesNotMatch(JSON.stringify(problem), privateIds)
    const list = await problem.back().back()
    assert.equal(row(list, "Build Box").value, "Offline")
    assert.equal(row(list, "Connect over LAN").actions.length, 2)
    assert.deepEqual(updates(context.state), [])
  }
})

test("save rechecks local server, roster, account and peer values after review", async () => {
  const scenarios = [
    ({ server }) => Object.assign(server, { id: "other" }),
    ({ server }) => Object.assign(server, { machineId: "other" }),
    ({ server }) => Object.assign(server, { cloudDeviceId: "other" }),
    ({ server }) => Object.assign(server, { icon: "house" }),
    ({ roster }) => Object.assign(roster[0], { name: "Changed" }),
    ({ roster }) => Object.assign(roster[1], { name: "Changed" }),
    ({ roster }) => Object.assign(roster[1], { online: true }),
    ({ roster }) => Object.assign(roster[1], { addedBy: "Other" }),
    ({ roster }) => roster.pop(),
    ({ roster }) => roster.push(roster[1]),
    ({ account }) => Object.assign(account, { userId: "changed" }),
    ({ account }) => account.machines.shift(),
    ({ account }) => Object.assign(account.machines[1], { deviceId: "other" }),
    ({ account }) => Object.assign(account.machines[1], { serverId: "other" }),
    ({ account }) => Object.assign(account.machines[1], { name: "Changed" }),
    ({ account }) => Object.assign(account.machines[1], { icon: "server.rack" }),
    ({ account }) => Object.assign(account.machines[1], { reportedIcon: "house" }),
    ({ account }) => account.machines.push(account.machines[1])
  ]
  for (const mutate of scenarios) {
    const { api, state } = fixture()
    const saveAction = action(review(await edit(api), "Renamed"), "Save")
    mutate(state)
    const problem = await saveAction.change({})
    assert.match(problem.note, /changed/, String(mutate))
    assert.deepEqual(updates(state), [])
    assert.equal(state.refreshes, 0)
  }
})

test("a failed update never reports success or exposes bridge errors", async () => {
  for (const reply of [new Error("private-error"), { ok: false }, { ok: 1 }]) {
    const { api, state } = fixture()
    state.update = () => {
      if (reply instanceof Error) throw reply
      return reply
    }
    const problem = await save(await edit(api), "Renamed")
    assert.match(problem.note, /confirm/)
    assert.doesNotMatch(JSON.stringify(problem), privateIds)
    assert.equal(state.refreshes, 0)
    assert.equal(updates(state).length, 1)
    assert.equal(state.calls.at(-1)[0], "updateMachine")
  }
})

test("a verified write also needs matching values and ownership on readback", async () => {
  for (const change of [
    ({ peer }) => Object.assign(peer, { name: "Old" }),
    ({ peer }) => Object.assign(peer, { icon: undefined, reportedIcon: "macmini" }),
    ({ peer }) => Object.assign(peer, { deviceId: "other" }),
    ({ state }) => Object.assign(state.account, { userId: "other" }),
    ({ state }) => state.account.machines.shift(),
    ({ state, peer }) => state.account.machines.push(peer)
  ]) {
    const context = fixture()
    const { api, state } = context
    const apply = state.update
    state.update = (fields) => {
      const result = apply(fields)
      change(context)
      return result
    }
    const problem = await save(choose(await edit(api), "Mac mini"), "Renamed")
    assert.match(problem.note, /confirm/, String(change))
    assert.doesNotMatch(JSON.stringify(problem), privateIds)
    assert.equal(state.refreshes, 0)
    assert.equal(updates(state).length, 1)
  }
})
