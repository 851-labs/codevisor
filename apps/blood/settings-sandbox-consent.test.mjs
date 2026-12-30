import assert from "node:assert/strict"
import { test } from "node:test"

import { cloudPanels } from "./settings-cloud.mjs"
import { fixture } from "./settings-sandboxes-fixture.mjs"
import { sandboxesPanel } from "./settings-sandboxes.mjs"
import {
  busy,
  click,
  expectFailure,
  finish,
  line,
  load,
  open,
  rejected,
  start
} from "./settings-service-fixture.mjs"
import { settingsService } from "./settings-service.mjs"

const tab = { ...open, tab: "sandboxes" }
const statement = "Sandboxes run from Codevisor Cloud, which keeps your keys and sign-ins."
const pending = { userId: "private-person", agreed: false, statementVersion: 1 }
const agreed = { ...pending, agreed: true }
const other = { ...pending, userId: "different-person" }
const newer = { ...pending, statementVersion: 2 }
const unavailable = new Error("private failure")
const read = ["sandboxConsent", {}]
const write = ["enableSandboxes", { userId: pending.userId, statementVersion: 1 }]

function setup(responses, options = {}, context = {}) {
  const local = fixture()
  const calls = []
  const api = { ...local.api, secureFields: true, ...context }
  const panels = cloudPanels(
    {
      mode: "interactive",
      record: { port: 1234 },
      signal: new AbortController().signal,
      checkMachine: async () => {},
      cloud: async (op, fields) => {
        const response = responses[calls.length]
        calls.push([op, fields])
        if (response instanceof Error) throw response
        return structuredClone(response)
      },
      ...options
    },
    api
  )
  const service = settingsService({ sandboxes: sandboxesPanel, ...panels }, api)
  return { ...local, calls, panels, service }
}

function localControls(page) {
  const account = page.groups.find((group) => group.title === "Accounts").rows[0]
  const add = account.actions.find((item) => item.title === "Add Profile")
  assert.equal(add.disabled, false)
  assert.doesNotMatch(
    JSON.stringify(page),
    /private-person|different-person|private failure|Continue/
  )
  return add
}

async function confirmation(service) {
  const page = await load(service, tab)
  assert.equal(page.title, "Sandboxes")
  assert.equal(page.note, statement)
  assert.deepEqual(page.groups, [])
  assert.deepEqual(page.fields, [])
  assert.equal(page.actions.length, 1)
  const [button] = page.actions
  assert.equal(button.title, "Continue")
  assert.equal(button.writing, true)
  assert.ok(button.confirm.includes(statement))
  assert.doesNotMatch(JSON.stringify(page), /private-person|different-person/)
  return click(page, button.id, { confirmed: true })
}

test("only installed personal Cloud settings override the local panel", async () => {
  for (const [options, context] of [
    [{ mode: "read-only" }],
    [{ mode: undefined, live: true }],
    [{ cloud: undefined }],
    [{}, { secureFields: false }],
    [{}, { secureFields: "true" }],
    [{}, { write: undefined }]
  ]) {
    const { service, calls, panels } = setup([pending], options, context)
    assert.equal(Object.hasOwn(panels, "sandboxes"), false)
    const page = await load(service, tab)
    assert.ok(page.groups.some((group) => group.title === "Profiles"))
    assert.deepEqual(calls, [])
  }
})

test("signed out, unavailable and already agreed keep local editing without linking identities", async () => {
  for (const response of [
    { userId: null },
    unavailable,
    { reason: "storageFailed" },
    { ...pending, userId: " " },
    { ...pending, agreed: 0 },
    { ...pending, statementVersion: "1" },
    { ...pending, statementVersion: 0 },
    { ...pending, status: 500 },
    agreed
  ]) {
    const { service, calls, writes } = setup([response])
    const page = await load(service, tab)
    const add = localControls(page)
    const editor = await load(service, click(page, add.id))
    assert.ok(editor.fields.length)
    assert.deepEqual(calls, [read])
    assert.deepEqual(writes, [])
  }
})

test("Refresh checks for personal consent even on a machine with its own Cloud device ID", async () => {
  const { service, api, calls } = setup([unavailable, pending, pending, agreed, agreed])
  api.info.cloudDeviceId = "unrelated-device"
  const page = await load(service, tab)
  localControls(page)
  const refresh = page.actions.find((item) => item.title === "Refresh")
  const consent = await load(service, click(page, refresh.id))
  assert.equal(consent.note, statement)
  const request = click(consent, consent.actions[0].id, { confirmed: true })
  localControls(await load(service, request))
  assert.deepEqual(calls, [read, read, read, write, read])
})

test("Continue confirms the Swift statement and reads back the same person's consent once", async () => {
  const { calls, reads, writes, service } = setup([pending, pending, agreed, agreed])
  const request = await confirmation(service)
  assert.deepEqual(service(line({ ...request, confirmed: false })), rejected)
  assert.deepEqual(calls, [read])
  assert.deepEqual(reads, [])

  const task = start(service, request)
  assert.deepEqual(service(line(request)), busy)
  localControls(await finish(service, task))
  assert.deepEqual(service(line(request)), rejected)
  assert.deepEqual(calls, [read, read, write, read])
  assert.deepEqual(writes, [])
})

test("an account change, sign-out or failed recheck invalidates confirmation before PUT", async () => {
  for (const response of [other, { userId: null }, unavailable, { ...pending, agreed: null }]) {
    const { calls, service } = setup([pending, response])
    await expectFailure(service, await confirmation(service), "unconfirmed")
    assert.deepEqual(calls, [read, read])
  }
})

test("closing settings while confirming prevents a native write", async () => {
  const controller = new AbortController()
  const { calls, service } = setup([pending, pending], { signal: controller.signal })
  const request = await confirmation(service)
  controller.abort()
  await expectFailure(service, request, "unconfirmed")
  assert.deepEqual(calls, [read])
})

test("consent already saved elsewhere needs no PUT", async () => {
  const { calls, service } = setup([pending, agreed])
  localControls(await load(service, await confirmation(service)))
  assert.deepEqual(calls, [read, read])
})

test("a changed statement never offers the old text or retries a conflict", async () => {
  for (const responses of [[newer], [pending, newer], [pending, pending, { status: 409 }]]) {
    const { calls, service, reads } = setup(responses)
    let request = tab
    if (responses.length > 1) request = await confirmation(service)
    const page = await load(service, request)
    assert.match(page.note, /statement has changed/)
    assert.ok(!JSON.stringify(page).includes(statement))
    assert.ok(page.actions.every((action) => !action.writing))
    assert.deepEqual(reads, [])
    assert.deepEqual(calls, [read, read, write].slice(0, responses.length))
  }
})

test("uncertain receipts and failed readbacks never unlock settings or replay the PUT", async () => {
  for (const response of [
    unavailable,
    { reason: "private failure" },
    { userId: null },
    { ...other, agreed: true },
    { ...newer, agreed: true },
    { ...agreed, agreed: 1 },
    pending
  ]) {
    for (const replies of [[response], [agreed, response]]) {
      const { calls, reads, service } = setup([pending, pending, ...replies])
      const request = await confirmation(service)
      await expectFailure(service, request, "unconfirmed")
      assert.deepEqual(service(line(request)), rejected)
      assert.deepEqual(calls, [read, read, write, read].slice(0, replies.length + 2))
      assert.deepEqual(reads, [])
    }
  }
})

test("a lost PUT response consumes the action even if its handler is called again", async () => {
  const { panels, calls } = setup([pending, pending, unavailable, pending])
  const page = await panels.sandboxes()
  const { change } = page.actions[0]
  const failure = /^Error: Couldn’t confirm sandbox consent/
  await assert.rejects(change(), failure)
  await assert.rejects(change(), failure)
  assert.deepEqual(calls, [read, read, write])
})
