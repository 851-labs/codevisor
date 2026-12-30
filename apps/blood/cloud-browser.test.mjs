import assert from "node:assert/strict"
import { test } from "node:test"

import { personalAccount } from "./cloud-email.mjs"
import { settingsService } from "./settings-service.mjs"
import { action, finish, line, page, start } from "./settings-transport-fixture.mjs"

const user = { id: "hidden-person", name: "June" }
const first = "one-time-connect"
const second = "one-time-callback"
const denied = { route: "@settings-panel", ok: false }

function state(signed = false) {
  const calls = []
  const cloud = {
    user: signed ? user : null,
    providers: ["credential"],
    methods: ["apple", "github"],
    link: signed ? first : ""
  }
  async function send(op, fields) {
    calls.push([op, fields])
    switch (op) {
      case "status":
        return { user: cloud.user, providers: cloud.providers }
      case "loginMethods":
        return { methods: cloud.methods }
      case "beginBrowser":
        return { link: cloud.link }
      case "completeBrowser":
        return { user: cloud.result ?? user, providers: cloud.linked ?? ["github", "credential"] }
      default:
        throw new Error()
    }
  }
  const open = settingsService(
    { account: () => personalAccount(send, () => ({ title: "Back" })) },
    { write() {}, secureFields: true }
  )
  const select = (panel, title) => page(open, action(panel, title))
  const methods = async () =>
    select(
      await page(open, start("account")),
      signed ? "Connect Account…" : "More Sign-In Options…"
    )
  const begin = async () =>
    finish(open, action(await methods(), signed ? "Connect GitHub" : "Continue with GitHub"))
  return { open, calls, cloud, begin, methods, select }
}

test("a sign-in callback is valid only once for the waiting page and never rendered", async () => {
  const { open, calls, begin } = state()
  const reply = await begin()
  assert.equal(reply.cloud_provider, "github")
  assert.equal(reply.cloud_link, "")
  const { panel } = reply
  assert.equal(panel.back, true)
  assert.deepEqual(panel.fields, [])
  const input = { token: panel.token, cloud_return: second }
  assert.deepEqual(open(line({ ...input, tab: "account" })), denied)
  assert.deepEqual(open(line({ ...input, token: "stale" })), denied)
  assert.deepEqual(open(line({ ...input, cloud_return: "\n" })), denied)
  assert.deepEqual(open(line({ ...input, cloud_return: "a".repeat(4097) })), denied)
  assert.equal(calls.length, 3)
  const done = await finish(open, input)
  assert.equal(done.panel.title, "Codevisor Cloud")
  assert.match(JSON.stringify(done.panel), /June/)
  assert.doesNotMatch(JSON.stringify(done), /hidden-person|one-time/)
  assert.deepEqual(calls.at(-1), [
    "completeBrowser",
    { provider: "github", userId: null, code: second }
  ])
  assert.deepEqual(open(line(input)), denied)
})

test("linking requires explicit confirmation and binds the callback to that user", async () => {
  const { open, calls, methods } = state(true)
  const choices = await methods()
  const request = action(choices, "Connect GitHub")
  assert.equal(request.confirmed, true)
  assert.deepEqual(open(line({ ...request, confirmed: false })), denied)
  assert.equal(calls.length, 2)
  const reply = await finish(open, request)
  assert.deepEqual(calls[2], ["beginBrowser", { provider: "github", userId: user.id }])
  assert.equal(reply.cloud_link, first)
  assert.equal(reply.cloud_provider, "github")
  assert.doesNotMatch(JSON.stringify(reply.panel), /hidden-person|one-time/)
  const result = await finish(open, { token: reply.panel.token, cloud_return: second })
  assert.match(JSON.stringify(result.panel), /GitHub/)
  assert.doesNotMatch(JSON.stringify(result), /hidden-person|one-time/)
  assert.deepEqual(calls.at(-1), [
    "completeBrowser",
    { provider: "github", userId: user.id, code: second }
  ])
})

test("already linked providers are skipped and invalid discovery data offers retry", async () => {
  const { cloud, methods, select } = state(true)
  cloud.methods = ["apple", "unknown"]
  const retry = await methods()
  assert.match(retry.note, /check available/)
  cloud.providers.push("apple")
  cloud.methods = ["apple", "github"]
  const choices = await select(retry, "Try Again")
  assert.doesNotMatch(JSON.stringify(choices), /Apple/)
  assert.match(JSON.stringify(choices), /Connect GitHub/)
  cloud.methods = ["apple"]
  const none = await methods()
  assert.match(none.note, /already connected/)
})

test("cancel and navigation never exchange a browser response", async () => {
  for (const leave of ["cancel", "back", "reopen"]) {
    const { open, calls, begin } = state()
    const { panel } = await begin()
    const { token } = panel
    if (leave === "back") await finish(open, { ...start("account"), token })
    if (leave === "reopen") await page(open, start("account"))
    if (leave === "cancel") {
      const result = await finish(open, { token, cloud_return: "" })
      assert.match(result.panel.note, /cancelled/)
    }
    assert.deepEqual(open(line({ token, cloud_return: second })), denied)
    assert.ok(!calls.some(([op]) => op === "completeBrowser"))
  }
})

test("link failures keep the old account and never switch users", async () => {
  for (const change of ["user", "providers", "missing link", "link too long", "bad token"]) {
    const { open, cloud, begin } = state(true)
    if (change === "user") cloud.result = { id: "somebody-else" }
    if (change === "providers") cloud.linked = ["apple"]
    if (change === "missing link") cloud.link = ""
    if (change === "link too long") cloud.link = "x".repeat(4097)
    if (change === "bad token") cloud.link = "bad\rvalue"
    const reply = await begin()
    let result = reply
    if (reply.cloud_provider)
      result = await finish(open, { token: reply.panel.token, cloud_return: second })
    assert.match(result.panel.note, /verify this sign-in/)
    assert.doesNotMatch(JSON.stringify(result), /somebody-else|hidden-person|one-time/)
  }
})

test("page factories cannot start a browser outside an authorized account command", async () => {
  const waiting = {
    title: "Unsafe",
    back: () => ({}),
    browser: { provider: "apple", link: first },
    complete: () => ({})
  }
  for (const tab of ["account", "plugins", "machines"]) {
    for (const editable of [true, false]) {
      const invoke = settingsService(
        { [tab]: () => waiting },
        { secureFields: true, write: editable ? () => {} : undefined }
      )
      const res = await finish(invoke, start(tab))
      assert.equal(res.ok, false)
      assert.equal(res.cloud_link, undefined)
      assert.equal(res.cloud_provider, undefined)
    }
  }
})
