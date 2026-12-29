import assert from "node:assert/strict"
import { setImmediate } from "node:timers/promises"

const route = "@settings-panel"
const rejected = { route, ok: false }
const busy = { ...rejected, reason: "busy" }
const open = { tab: "skills", token: "", action: 0, confirmed: false, fields: [] }
const line = (input) => route + ":" + JSON.stringify(input)
const poll = (service, task) => service(line({ task }))

function click({ tab, token, fields }, action, overrides = {}) {
  return {
    tab,
    token,
    action,
    confirmed: false,
    fields: fields.map(({ key, value }) => ({ key, value })),
    ...overrides
  }
}

function start(service, input) {
  const reply = service(line(input))
  assert.deepEqual(reply, { route, ok: true, waiting: true, key: reply.key })
  assert.equal(typeof reply.key, "string")
  assert.ok(reply.key.length)
  return reply.key
}

async function finish(service, key) {
  await setImmediate()
  const reply = poll(service, key)
  assert.deepEqual(reply, { route, ok: true, key, panel: reply.panel })
  assert.equal(typeof reply.panel.token, "string")
  assert.ok(reply.panel.token.length)
  return reply.panel
}

async function load(service, input = open) {
  return finish(service, start(service, input))
}

async function expectFailure(service, input, reason, message) {
  const key = start(service, input)
  await setImmediate()
  assert.deepEqual(poll(service, key), { ...rejected, key, reason }, message)
  assert.deepEqual(poll(service, key), rejected)
}

export { route, rejected, busy, open, line, poll, click, start, finish, load, expectFailure }
