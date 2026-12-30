import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"

import { managedServer } from "./mac/managed-fixture.mjs"
import { bundled } from "./settings-plugins-fixture.mjs"
import {
  action,
  finish,
  line,
  mutations,
  page,
  pipe,
  start
} from "./settings-transport-fixture.mjs"
import { managedClient } from "./worktree.mjs"

const installed = { skip: process.platform !== "darwin" }
const user = { id: "internal-user", email: "june@example.com", name: "June" }
const password = "fixture-only-password"
const catalog = "/v1/plugins/catalog"
const details = catalog + "/dev.example%2Fissues"
const install = "POST " + details + "/install"
const item = {
  id: "dev.example/issues",
  name: "Issues",
  publisher: "dev.example",
  description: "Track issues",
  version: "1.2.3",
  source: "first-party",
  transport: "stdio",
  install: { kind: "bundled" },
  capabilities: bundled().capabilities
}

async function fixture(t, mode = "interactive") {
  const routes = {}
  const server = await managedServer(t, { routes })
  const { pages, home } = server
  pages.set("/v1/cloud", { connected: false })
  pages.set("/v1/mcps", [])
  pages.set("/v1/sync/mcp-overlays", { namespace: "mcp-overlays", entries: [] })
  pages.set(catalog, { entries: [item] })
  pages.set(details, item)
  routes[install] = () => {
    pages.set("/v1/mcps", [bundled()])
    return { status: 200, body: bundled() }
  }
  const path = join(
    home,
    "Library",
    "Application Support",
    "Codevisor Blood",
    "plugin-consent.json"
  )
  const outbox = () => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")).entries : [])
  const calls = []
  const state = { user: null, publishers: [], sent: [], result: { ok: true } }
  async function cloud(op, fields) {
    calls.push(op)
    switch (op) {
      case "status":
        return { user: state.user, providers: ["credential", "github"] }
      case "signIn":
        assert.deepEqual(fields, { email: user.email, password })
        state.user = user
        return { user, providers: ["credential", "github"] }
      case "preferences":
        return { userId: state.user?.id ?? null, blockedPublishers: state.publishers }
      case "deleteAccount":
        if (fields.userId !== state.user?.id) return { reason: "checkAccount" }
        if (state.failure) return { reason: state.failure, private: "internal-user" }
        state.user = null
        return { deleted: true, user: null }
      case "signOut":
        if (fields.userId !== state.user?.id) return { ok: false }
        state.user = null
        return { user: null }
      case "consent":
        state.sent.push({ ...fields, saved: outbox() })
        return state.result
      default:
        throw new Error()
    }
  }
  const client = await managedClient(home, mode, cloud)
  t.after(() => client.close())
  const reader = await pipe(t, client.open)
  async function open(request) {
    const reply = await reader(request)
    assert.doesNotMatch(JSON.stringify(reply), /internal-user|fixture-only-password|other-account/)
    return reply
  }
  const homePage = (tab) => page(open, start(tab))
  const press = (panel, title) => page(open, action(panel, title))
  const account = async () => press(await homePage("account"), "Manage Account…")
  async function signIn() {
    const form = await account()
    assert.equal(form.title, "Sign In")
    assert.equal(form.fields[1].secret, true)
    assert.equal(form.fields[1].value, "")
    const request = action(form, "Sign In")
    request.fields[0].value = "JUNE@example.com"
    request.fields[1].value = password
    return page(open, request)
  }
  async function review() {
    const browse = await press(await homePage("plugins"), "Browse Plugins")
    const detail = await press(browse, "Details")
    return press(detail, "Add…")
  }
  return { state, calls, open, homePage, press, account, signIn, review, server, outbox }
}

test(
  "a read-only account page never reaches the native session or changes settings",
  { skip: process.platform === "win32" },
  async (t) => {
    const f = await fixture(t, "read-only")
    assert.equal((await f.homePage("account")).title, "Account")
    await f.homePage("plugins")
    assert.deepEqual(f.calls, [])
    assert.deepEqual(mutations(f.server), [])
  }
)

test(
  "personal sign-in and confirmed sign-out stay separate from machine registration",
  installed,
  async (t) => {
    const f = await fixture(t)
    assert.deepEqual(f.calls, [])
    const machine = await f.homePage("account")
    assert.match(JSON.stringify(machine), /Not linked/)
    assert.deepEqual(f.calls, [])
    const signed = await f.signIn()
    assert.match(JSON.stringify(signed), /june@example.com/)
    assert.match(JSON.stringify(signed), /GitHub/)
    assert.deepEqual(f.calls, ["status", "signIn"])
    const submit = action(signed, "Sign Out")
    assert.ok(submit.confirmed)
    assert.equal((await f.open(line({ ...submit, confirmed: false }))).ok, false)
    assert.equal(f.state.user, user)
    const result = await page(f.open, submit)
    assert.equal(result.title, "Sign In")
    assert.equal(f.state.user, null)
    assert.deepEqual(f.calls, ["status", "signIn", "signOut"])
    assert.deepEqual(mutations(f.server), [])
  }
)

test("a stale sign-out confirmation never signs a different person out", installed, async (t) => {
  const f = await fixture(t)
  const signed = await f.signIn()
  f.state.user = { id: "other-account" }
  const result = await f.press(signed, "Sign Out")
  assert.match(result.note, /confirm sign-out/)
  assert.equal(f.state.user.id, "other-account")
  assert.deepEqual(mutations(f.server), [])
})

test(
  "the native account request stops when the connected app loses ownership",
  installed,
  async (t) => {
    const f = await fixture(t)
    const machine = await f.homePage("account")
    f.server.pages.get("/v1/health").appOwned = false
    const result = await finish(f.open, action(machine, "Manage Account…"))
    assert.ok(!result.ok || result.panel.actions.some((x) => x.title === "Try Again"))
    assert.deepEqual(f.calls, [])
    assert.deepEqual(mutations(f.server), [])
  }
)

test(
  "an invalid Cloud preference response offers retry without exposing catalog actions",
  installed,
  async (t) => {
    const f = await fixture(t)
    f.state.publishers = ["dev.example"]
    const unavailable = await f.homePage("plugins")
    assert.deepEqual(
      unavailable.actions.map((x) => x.title),
      ["Try Again"]
    )
    f.state.user = user
    const restored = await f.press(unavailable, "Try Again")
    const filtered = await f.press(restored, "Browse Plugins")
    assert.doesNotMatch(JSON.stringify(filtered), /Issues|dev\.example/)
    assert.deepEqual(mutations(f.server), [])
  }
)

for (const change of ["account", "publisher"]) {
  test(
    "a change to the " + change + " during review invalidates the install",
    installed,
    async (t) => {
      const f = await fixture(t)
      f.state.user = user
      const review = await f.review()
      if (change === "account") f.state.user = { id: "other-account" }
      else f.state.publishers.push("dev.example")
      const result = await f.press(review, "Install")
      assert.match(result.note, /changed|try again/i)
      assert.deepEqual(f.outbox(), [])
      assert.deepEqual(f.state.sent, [])
      assert.deepEqual(mutations(f.server), [])
    }
  )
}

test(
  "a deferred receipt stays with its user and retries only on that account",
  installed,
  async (t) => {
    const f = await fixture(t)
    f.state.user = user
    f.state.result = { ok: false }
    assert.equal((await f.press(await f.review(), "Install")).title, "Issues")
    assert.deepEqual(mutations(f.server), [install])
    const [sent] = f.state.sent
    assert.equal(sent.userId, user.id)
    assert.equal(sent.body.pluginId, item.id)
    assert.deepEqual(sent.saved, f.outbox())
    assert.match(sent.saved[0].account, /^[a-f0-9]{64}$/)
    assert.deepEqual(sent.saved[0].body, sent.body)
    f.state.result = { ok: true }
    f.state.user = { id: "other-account" }
    await f.homePage("plugins")
    assert.equal(f.state.sent.length, 1)
    f.state.user = user
    await f.homePage("plugins")
    assert.equal(f.state.sent.length, 2)
    assert.deepEqual(f.state.sent[1].body, sent.body)
    assert.deepEqual(f.outbox(), [])
    await f.homePage("plugins")
    assert.equal(f.state.sent.length, 2)
    assert.deepEqual(mutations(f.server), [install])
  }
)

test(
  "unowned receipts sync once at sign-in and a permanent rejection is not replayed",
  installed,
  async (t) => {
    const f = await fixture(t)
    await f.press(await f.review(), "Install")
    assert.equal(f.outbox()[0].account, null)
    assert.deepEqual(f.state.sent, [])
    f.state.result = { status: 400 }
    await f.signIn()
    assert.equal(f.state.sent.length, 1)
    assert.equal(f.state.sent[0].userId, user.id)
    assert.deepEqual(f.outbox(), [])
    await f.account()
    assert.equal(f.state.sent.length, 1)
    assert.deepEqual(mutations(f.server), [install])
  }
)

test(
  "a confirmed personal deletion is identity-bound, single use and separate from the machine",
  installed,
  async (t) => {
    const f = await fixture(t)
    const signed = await f.signIn()
    const button = signed.groups.at(-1).rows[0].actions[0]
    assert.equal(button.title, "Delete Account")
    assert.equal(button.destructive, true)
    assert.match(button.confirm, /Permanently.*june@example.com/)
    assert.match(button.confirm, /all your machines/)
    assert.match(button.confirm, /Local files and chats/)
    assert.match(button.confirm, /can’t be undone/)
    const submit = action(signed, button.title)
    assert.equal(submit.confirmed, true)
    assert.equal((await f.open(line({ ...submit, confirmed: false }))).ok, false)
    assert.equal(f.state.user, user)
    assert.deepEqual(f.calls, ["status", "signIn"])
    const result = await page(f.open, submit)
    assert.equal(result.title, "Sign In")
    assert.match(result.note, /deleted/)
    assert.equal(result.fields[0].value, "")
    assert.equal(f.state.user, null)
    assert.equal((await f.open(line(submit))).ok, false)
    assert.deepEqual(f.calls, ["status", "signIn", "deleteAccount"])
    assert.deepEqual(mutations(f.server), [])
  }
)

test("reviewing a different page expires the delete account confirmation", installed, async (t) => {
  const f = await fixture(t)
  const signed = await f.signIn()
  const submit = action(signed, "Delete Account")
  await f.press(signed, "Refresh")
  assert.equal((await f.open(line(submit))).ok, false)
  assert.equal(f.state.user, user)
  assert.equal(f.calls.includes("deleteAccount"), false)
})

test("a changed account cannot inherit an earlier approval", installed, async (t) => {
  const f = await fixture(t)
  const signed = await f.signIn()
  f.state.user = { id: "other-account" }
  const result = await f.press(signed, "Delete Account")
  assert.match(result.note, /No deletion request/)
  assert.equal(f.state.user.id, "other-account")
  assert.deepEqual(mutations(f.server), [])
})

for (const [failure, note] of [
  ["signInAgain", /Sign out and sign in again/],
  ["unconfirmed", /couldn’t confirm/],
  ["cleanupFailed", /deleted.*Keychain/],
  ["rateLimited", /Too many requests/]
]) {
  test(
    "deletion reports " + failure + " without automatically trying again",
    installed,
    async (t) => {
      const f = await fixture(t)
      const signed = await f.signIn()
      f.state.failure = failure
      const result = await f.press(signed, "Delete Account")
      assert.match(result.note, note)
      assert.deepEqual(
        result.actions.map((button) => button.title),
        ["Refresh"]
      )
      await f.press(result, "Refresh")
      assert.deepEqual(f.calls, ["status", "signIn", "deleteAccount", "status"])
      assert.deepEqual(mutations(f.server), [])
    }
  )
}
