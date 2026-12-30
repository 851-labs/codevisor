import assert from "node:assert/strict"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"

import {
  click,
  expectFailure,
  line,
  load,
  open,
  rejected,
  route,
  start,
  finish
} from "./settings-service-fixture.mjs"
import { settingsService } from "./settings-service.mjs"
import { providerStatus, signInWrite } from "./settings-sign-in.mjs"

const begin = { ...open, tab: "harnesses" }
const host = "accounts.example.org"
const url = "https://" + host + "/connect?state=sample-value"
const context = { write: () => {}, authAvailable: true, secureFields: true }
const auth = { title: "Test Sign-In", authPending: true, authUrl: url }
const visit = (page, domain = host) => line({ visit: page.token, host: domain })
const state = (page) => settingsService({ harnesses: () => page }, context)

test("the sign-in page names the destination and waits for an explicit visit by the current token", async () => {
  const service = state(auth)
  const page = await load(service, begin)
  assert.equal(page.actions.length, 1)
  const action = page.actions[0]
  assert.equal(action.title, "Open Browser…")
  assert.equal(action.auth_host, host)
  assert.ok(action.confirm.includes(host))
  assert.doesNotMatch(JSON.stringify(page), /sample-value|https:/)
  assert.deepEqual(service(visit(page, "wrong.example.org")), rejected)
  assert.deepEqual(service(line(click(page, action.id, { confirmed: true }))), rejected)
  assert.deepEqual(service(visit(page)), { route, key: page.token, ok: true, auth_url: url })
  assert.deepEqual(service(line({ visit: page.token, host, confirmed: true })), rejected)
})

test("a pending sign-in resumes without a second login or a reusable page token", async () => {
  let starts = 0
  let cancellations = 0
  const cancel = {
    title: "Cancel Sign-In",
    authCancel: true,
    confirm: "Cancel now?",
    change(values) {
      assert.deepEqual(values, {})
      cancellations++
      return { title: "Cancelled" }
    }
  }
  const service = settingsService(
    {
      skills: () => ({ title: "Skills" }),
      harnesses() {
        starts++
        return {
          ...auth,
          actions: [cancel],
          fields: [{ key: "answer", title: "Code", required: true, secret: true }]
        }
      }
    },
    context
  )
  const first = await load(service, begin)
  assert.equal(first.actions[1].auth_cancel, true)
  assert.deepEqual(service(line({ watch: first.token })), rejected)
  await load(service)
  assert.deepEqual(service(visit(first)), rejected)
  const second = await load(service, begin)
  assert.notEqual(second.token, first.token)
  assert.equal(starts, 1)
  assert.deepEqual(service(visit(first)), rejected)
  const stop = click(second, second.actions[1].id, { fields: [] })
  assert.deepEqual(service(line(stop)), rejected)
  stop.confirmed = true
  assert.deepEqual(
    service(line({ ...stop, fields: [{ key: "answer", value: "ignored" }] })),
    rejected
  )
  assert.equal(cancellations, 0)
  assert.equal((await load(service, stop)).title, "Cancelled")
  assert.equal(cancellations, 1)
  assert.deepEqual(service(visit(second)), rejected)
  assert.deepEqual(service(line(stop)), rejected)
  await load(service, begin)
  assert.equal(starts, 2)
})

test("only explicitly supported managed Mac settings can receive a sign-in page", async () => {
  for (const disabled of [
    { write: undefined },
    { secureFields: false },
    { authAvailable: false }
  ]) {
    const service = settingsService({ harnesses: () => auth }, { ...context, ...disabled })
    await expectFailure(service, begin, "unavailable")
  }
  for (const bad of [
    { authPending: false },
    { back: () => auth },
    { actions: [{ title: "Back", authCancel: true, run: () => auth }] }
  ]) {
    await expectFailure(state({ ...auth, ...bad }), begin, "unavailable")
  }
  await expectFailure(settingsService({ skills: () => auth }, context), open, "unavailable")
})

test("invalid browser destinations never disable explicit cancellation", async () => {
  const urls = [
    "http://example.org/",
    "https://localhost/",
    "https://example.local/",
    "file:///private/etc",
    "https://127.0.0.1/",
    "https://[::1]/",
    "https://example.org:8443/login",
    "https://person@accounts.example.org/",
    "https://accounts.example.org/\nsuffix",
    "https://accounts.example.org\\evil",
    "https://a.example/" + "a".repeat(8193),
    "javascript:alert()",
    "https:///example.org/",
    "https://a..example/",
    "https://@example.org/"
  ]
  for (const authUrl of urls) {
    const service = state({
      ...auth,
      authUrl,
      actions: [
        {
          title: "Cancel Sign-In",
          authCancel: true,
          confirm: "Cancel?",
          change: () => ({ title: "Cancelled" })
        }
      ]
    })
    const page = await load(service, begin)
    assert.equal(page.actions.length, 1)
    assert.equal(page.actions[0].auth_cancel, true)
    assert.deepEqual(service(visit(page)), rejected)
    assert.equal((await load(service, click(page, 1, { confirmed: true }))).title, "Cancelled")
  }
})

const probe = () => signInWrite("POST", "harnesses/codex/accounts/me/auth/probe", 200, false)

test("auth polling stops at a private prompt and never submits an answer twice", async () => {
  const answers = []
  const service = state({
    ...auth,
    observe: async () => {
      assert.ok(probe())
      return {
        ...auth,
        authUrl: undefined,
        fields: [{ key: "code", title: "Private code", secret: true, required: true }],
        actions: [
          {
            title: "Submit",
            confirm: "Submit code?",
            change: ({ code }) => {
              assert.equal(probe(), false)
              answers.push(code)
              return { title: "Success" }
            }
          }
        ]
      }
    }
  })
  const page = await load(service, begin)
  assert.equal(page.watch_ms, 2000)
  assert.equal(probe(), false)
  const key = start(service, { watch: page.token })
  assert.deepEqual(service(visit(page)), rejected)
  const prompt = await finish(service, key)
  assert.equal(probe(), false)
  assert.equal(prompt.watch_ms, undefined)
  assert.deepEqual(service(visit(page)), rejected)
  assert.deepEqual(service(line({ watch: prompt.token })), rejected)
  assert.equal(prompt.fields[0].secret, true)
  assert.equal(prompt.fields[0].value, "")
  const input = click(prompt, 1, { confirmed: true })
  assert.deepEqual(service(line(input)), rejected)
  input.fields[0].value = "fake-answer"
  const response = await load(service, input)
  assert.equal(response.title, "Success")
  assert.doesNotMatch(JSON.stringify(response), /fake-answer/)
  assert.deepEqual(service(line(input)), rejected)
  assert.deepEqual(answers, ["fake-answer"])
})

test("provider and account routing checks exact paths, status codes and write permission", () => {
  const account = "harnesses/codex/accounts/test"
  const flow = "harnesses/pi/auth-flows/testing"
  const profile = "harnesses/opencode/accounts/example/providers/notes"
  for (const [method, path, code] of [
    ["POST", "harnesses/codex/accounts", 201],
    ["POST", account + "/login", 201],
    ["POST", account + "/logout", 200],
    ["POST", account + "/auth/probe", 200],
    ["POST", account + "/login/flow/answer", 200],
    ["DELETE", account + "/login/flow", 204],
    ["DELETE", account, 204],
    ["DELETE", flow, 204],
    ["POST", flow + "/answer", 200],
    ["POST", profile + "/login", 201],
    ["DELETE", profile, 204],
    ["POST", "harnesses/pi/providers/notes/login", 201]
  ]) {
    assert.equal(signInWrite(method, path, code, true), true, path)
    assert.equal(signInWrite(method, path, code, false), false)
    assert.equal(signInWrite(method, path, code + 1, true), false)
    assert.equal(signInWrite(method, path + "/extra", code, true), false)
    assert.equal(signInWrite(method, path + "?delete=true", code, true), false)
    assert.equal(signInWrite("PUT", path, code, true), false)
  }
  for (const invalid of [
    "harnesses/codex/accounts/default",
    "harnesses/codex/accounts/shared-machine",
    "harnesses/unknown/accounts/test",
    "harnesses/pi/providers/..",
    flow + "?replay=1",
    profile + "/extra",
    "harnesses/codex/auth-flows/other",
    "harnesses/pi/providers/%2e%2e",
    "harnesses/pi/auth-flows/."
  ])
    assert.equal(signInWrite("DELETE", invalid, 204, true), false, invalid)
  assert.ok(providerStatus(flow))
  assert.ok(providerStatus("harnesses/opencode/auth-flows/example"))
  assert.equal(providerStatus(flow + "/answer"), false)
  assert.equal(providerStatus(flow + "?test"), false)
})

test("switching tabs in the middle of a slow status check resumes the latest provider prompt", async () => {
  const gate = Promise.withResolvers()
  let starts = 0
  const service = settingsService(
    {
      skills: () => ({ title: "Skills" }),
      harnesses() {
        starts++
        return { ...auth, observe: () => gate.promise }
      }
    },
    context
  )
  const first = await load(service, begin)
  const check = start(service, { watch: first.token })
  await load(service)
  const resume = start(service, begin)
  assert.deepEqual(service(line({ task: check })), rejected)
  gate.resolve({
    ...auth,
    authUrl: undefined,
    fields: [{ title: "Authorization code", key: "code", secret: true }]
  })
  const page = await finish(service, resume)
  assert.equal(page.fields[0].secret, true)
  assert.notEqual(page.token, first.token)
  assert.deepEqual(service(visit(page)), rejected)
  assert.equal(starts, 1)
})

test("a prompt that looks the same after polling can still advance through the most recent controls", async () => {
  let latest = 0
  const service = state(step(1))
  function step(value) {
    return {
      ...auth,
      observe: () => step(value + 1),
      actions: [
        {
          title: "Cancel",
          authCancel: true,
          confirm: "Cancel sign-in?",
          change() {
            latest = value
            return { title: "Done" }
          }
        }
      ]
    }
  }
  const first = await load(service, begin)
  for (let count = 0; count < 2; count++) {
    const key = start(service, { watch: first.token })
    await setImmediate()
    assert.equal(service(line({ task: key })).unchanged, true)
  }
  const done = await load(service, click(first, 1, { confirmed: true }))
  assert.equal(done.title, "Done")
  assert.equal(latest, 3)
})
