import assert from "node:assert/strict"
import { test } from "node:test"

import { signInServer } from "./settings-sign-in-server.mjs"
import {
  action,
  failure,
  finish,
  line,
  mutations,
  page,
  pipe,
  start
} from "./settings-transport-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const mac = { skip: process.platform !== "darwin" }

async function open(t, pi = false) {
  const fixture = await signInServer(t, pi)
  const client = await managedClient(fixture.server.home, "interactive")
  t.after(() => client.close())
  const read = await pipe(t, client.open)
  const request = async (value) => {
    const reply = await read(value)
    assert.doesNotMatch(
      JSON.stringify(reply),
      /flow-sample|local-account|secret-prompt|synthetic-answer/
    )
    return reply
  }
  const root = await page(request, start("harnesses"))
  const details = await page(request, action(root, "Details"))
  const list = await page(request, action(details, pi ? "Manage Providers" : "Manage Accounts"))
  const choice = await page(request, action(list, "Sign In…"))
  const submit = action(choice, pi ? "Sign In" : "Device Code")
  assert.equal(submit.confirmed, true)
  assert.deepEqual(await request(line({ ...submit, confirmed: false })), failure)
  assert.deepEqual(mutations(fixture.server), [])
  const progress = await page(request, submit)
  assert.equal(progress.watch_ms, 2000)
  assert.equal(progress.auth_pending, true)
  return { ...fixture, request, progress }
}

test(
  "managed device sign-in presents a copyable code and verifies completion without resubmitting",
  mac,
  async (t) => {
    const { result, server, request, progress, account } = await open(t)
    assert.doesNotMatch(JSON.stringify(progress), /https:/)
    const code = progress.groups.flatMap((group) => group.rows).find((row) => row.device_code)
    assert.equal(code.value, "DEMO-1234")
    const host = "auth.openai.com"
    const visit = { visit: progress.token, host }
    assert.deepEqual(await request(line({ ...visit, host: "different.example" })), failure)
    assert.equal((await request(line(visit))).auth_url, "https://" + host + "/codex/device")
    assert.equal(result.probes, 0)
    const next = await finish(request, { watch: progress.token })
    assert.ok(next.ok)
    assert.equal(result.probes, 1)
    result.finish = true
    const done = await finish(request, { watch: next.panel?.token ?? progress.token })
    assert.equal(done.ok, true)
    assert.match(done.panel.note, /Signed in/)
    assert.equal(done.panel.auth_pending, undefined)
    assert.doesNotMatch(JSON.stringify(done), /DEMO-1234/)
    assert.deepEqual(await request(line(visit)), failure)
    assert.deepEqual(mutations(server), [
      "POST " + account + "/login",
      ...Array(2).fill("POST " + account + "/auth/probe")
    ])
  }
)

test(
  "leaving a local sign-in and returning preserves one pending authorization and rejects an old cancellation",
  mac,
  async (t) => {
    const { result, server, request, progress, account } = await open(t)
    const cancel = action(progress, "Cancel Sign-In")
    const again = await page(request, start("harnesses"))
    assert.notEqual(progress.token, again.token)
    assert.equal(again.auth_pending, true)
    assert.deepEqual(await request(line(cancel)), failure)
    const done = await page(request, action(again, "Cancel Sign-In"))
    assert.equal(result.cancelled, true)
    assert.match(done.note, /cancelled/)
    assert.deepEqual(mutations(server), [
      "POST " + account + "/login",
      "DELETE " + account + "/login/flow-sample"
    ])
  }
)

test(
  "Pi provider authentication can advance from a status check to one private answer and a verified receipt",
  mac,
  async (t) => {
    const { server, request, progress, status, providers } = await open(t, true)
    const { panel } = await finish(request, { watch: progress.token })
    assert.ok(panel)
    assert.equal(panel.watch_ms, undefined)
    assert.equal(panel.fields[0].secret, true)
    assert.equal(panel.fields[0].value, "")
    const input = action(panel, "Continue")
    assert.deepEqual(await request(line(input)), failure)
    input.fields[0].value = "synthetic-answer"
    const done = await page(request, input)
    assert.equal(done.auth_pending, undefined)
    assert.deepEqual(done.fields, [])
    assert.deepEqual(await request(line(input)), failure)
    assert.deepEqual(mutations(server), [
      "POST " + providers + "/openai/login",
      "POST " + status + "/answer"
    ])
  }
)
