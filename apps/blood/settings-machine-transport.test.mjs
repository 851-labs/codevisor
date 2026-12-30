import assert from "node:assert/strict"
import { test } from "node:test"

import { managedServer } from "./mac/managed-fixture.mjs"
import {
  action,
  date,
  failure,
  line,
  mutations,
  page,
  pipe,
  start
} from "./settings-transport-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const installed = { skip: process.platform !== "darwin" }

async function fixture(t, mode = "interactive") {
  const server = await managedServer(t)
  const info = server.pages.get("/v1/info")
  info.cloudDeviceId = "device-studio"
  const device = {
    deviceId: info.cloudDeviceId,
    serverId: info.id,
    name: info.name,
    icon: "macstudio",
    online: true,
    lastSeenAt: date
  }
  const userId = "personal-account"
  const calls = []
  const session = { userId }
  async function cloud(op, fields) {
    calls.push([op, fields])
    if (op === "machines") return { userId: session.userId, machines: [{ ...device }] }
    if (
      op === "updateMachine" &&
      fields.userId === session.userId &&
      fields.deviceId === device.deviceId
    ) {
      Object.assign(device, fields.changes)
      return { ok: true }
    }
    throw new Error("Unexpected Cloud call")
  }
  const client = await managedClient(server.home, mode, cloud)
  t.after(() => client.close())
  const open = await pipe(t, client.open)
  const press = (panel, title) => page(open, action(panel, title))
  const list = await page(open, start("machines"))
  const details = await press(list, "Details")
  assert.deepEqual(calls, [])
  async function review() {
    const edit = await press(details, "Edit…")
    const request = action(edit, "Choose…")
    assert.equal(request.fields[0].value, info.name)
    request.fields[0].value = "Work Laptop"
    const icons = await page(open, request)
    const draft = await press(icons, "Choose")
    assert.equal(draft.fields[0].value, "Work Laptop")
    const panel = await press(draft, "Review")
    assert.doesNotMatch(JSON.stringify([edit, draft, panel]), /device-studio|personal-account/)
    const save = action(panel, "Save")
    assert.equal(save.confirmed, true)
    return save
  }
  return { session, server, open, details, calls, review, device }
}

test(
  "installed Machines reviews and saves one verified Cloud device edit through the reader",
  installed,
  async (t) => {
    const { server, open, calls, review, device } = await fixture(t)
    const request = await review()
    assert.deepEqual(calls, [["machines", {}]])
    const receipt = await page(open, request)
    assert.equal(receipt.title, "Machine Saved")
    assert.equal(receipt.groups[0].rows[0].symbol, "laptopcomputer")
    assert.equal(device.name, "Work Laptop")
    assert.deepEqual(await open(line(request)), failure)
    assert.deepEqual(calls, [
      ["machines", {}],
      ["machines", {}],
      [
        "updateMachine",
        {
          userId: "personal-account",
          deviceId: "device-studio",
          changes: { name: "Work Laptop", icon: "laptopcomputer" }
        }
      ],
      ["machines", {}]
    ])
    assert.deepEqual(mutations(server), [])
  }
)

test("switching Cloud accounts during machine review sends no changes", installed, async (t) => {
  const { session, open, review, calls, device } = await fixture(t)
  const request = await review()
  session.userId = "different-account"
  assert.match((await page(open, request)).note, /changed/)
  assert.deepEqual(calls, [
    ["machines", {}],
    ["machines", {}]
  ])
  assert.equal(device.name, "Mac")
})

test(
  "read-only Machines offers no edit or Cloud sign-in",
  { skip: process.platform === "win32" },
  async (t) => {
    const { details, calls } = await fixture(t, "read-only")
    assert.doesNotMatch(JSON.stringify(details), /Edit|Sign In/)
    assert.deepEqual(calls, [])
  }
)
