import assert from "node:assert/strict"
import test from "node:test"

import { managedServer } from "./mac/managed-fixture.mjs"
import { catalog, resolve } from "./settings-plugin-guide-fixture.mjs"
import { bundled, createdAt } from "./settings-plugins-fixture.mjs"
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

const collection = "plugins/sample/accounts"
const save = "POST /v1/" + collection
const marker = "untrusted-plugin-error"
const signingSecret = "ab".repeat(16)
const userToken = "xoxp-synthetic"
const mail = "test@sample.invalid"
const password = "abcd efgh ijkl mnop"

async function fixture(t, slug) {
  const entry = catalog(slug)
  const state = { ids: [], accounts: [], bodies: [] }
  const routes = new Proxy(
    {},
    {
      get: (_, path) => {
        if (path === save)
          return (body) => {
            state.bodies.push(body)
            return state.post(body)
          }
        const id = path.match(/^GET \/v1\/plugins\/sample\/accounts\/([a-f\d-]+)\/guide$/)?.[1]
        if (!id) return undefined
        return () => {
          state.ids.push(id)
          if (state.missing)
            return {
              status: 409,
              body: { code: state.missing, error: marker, details: { step: { title: marker } } }
            }
          return { status: 200, body: { ...resolve(entry), accountId: id } }
        }
      }
    }
  )
  const server = await managedServer(t, { routes })
  const { pages, home } = server
  const plugin = {
    ...bundled(),
    id: "sample",
    catalogId: entry.id,
    catalogVersion: entry.version,
    args: [entry.id],
    name: entry.name
  }
  pages.set("/v1/mcps", [plugin])
  pages.set("/v1/sync/mcp-overlays", { namespace: "mcp-overlays", entries: [] })
  pages.set("/v1/plugins/catalog/" + encodeURIComponent(entry.id), entry)
  pages.set("/v1/" + collection, { accounts: state.accounts })
  const client = await managedClient(home, "interactive")
  t.after(() => client.close())
  const request = await pipe(t, client.open)
  const root = await page(request, start("plugins"))
  const details = await page(request, action(root, "Details"))
  assert.equal(details.title, entry.name)
  async function open() {
    return page(request, action(details, "Add Account…"))
  }
  async function submit(form, values) {
    const input = action(form, "Connect")
    for (const field of input.fields) field.value = values[field.key]
    return page(request, input)
  }
  return { state, server, request, open, submit, entry, details }
}

function account(plugin, id) {
  return {
    id,
    plugin,
    method: "fields",
    status: "ok",
    createdAt,
    label: "Team",
    identity: "Workspace",
    values: {},
    secretsSet: ["signingSecret", "userToken"]
  }
}

const native = { skip: process.platform !== "darwin" }

test(
  "Slack retries a disconnected Cloud webhook with the original account and fresh confirmation",
  native,
  async (t) => {
    const { state, server, request, open } = await fixture(t, "slack")
    const first = await open()
    assert.deepEqual(state.ids, [])
    state.missing = "cloudSignInRequired"
    const retry = await page(request, action(first, "Prepare Slack"))
    assert.match(retry.note, /Sign in to Codevisor Cloud/)
    assert.ok(!JSON.stringify(retry).includes(marker))
    const proceed = action(retry, "Try Again")
    assert.equal(proceed.confirmed, true)
    assert.equal((await request(line({ ...proceed, confirmed: false }))).ok, false)
    assert.equal(state.ids.length, 1)
    state.missing = undefined
    const form = await page(request, proceed)
    assert.equal(form.title, "Connect Slack")
    assert.equal(state.ids.length, 2)
    assert.equal(state.ids[0], state.ids[1])
    const jump = action(form, "Create Slack App")
    assert.equal((await request(line(jump))).ok, false)
    assert.deepEqual(mutations(server), [])
  }
)

test("unknown webhook errors cannot produce a sign-in or retry instruction", native, async (t) => {
  const { state, request, open } = await fixture(t, "slack")
  state.missing = "unrecognized"
  const failed = await page(request, action(await open(), "Prepare Slack"))
  assert.doesNotMatch(JSON.stringify(failed), /Sign in|untrusted|Try Again/)
  assert.deepEqual(failed.actions, [])
})

test(
  "two existing Slack identities on one workspace still allow a distinct verified UUID",
  native,
  async (t) => {
    const { state, request, open, submit, entry, server } = await fixture(t, "slack")
    state.accounts.push(account(entry.id, "first"), account(entry.id, "second"))
    state.post = ({ id }) => ({ status: 200, body: account(entry.id, id) })
    const form = await page(request, action(await open(), "Prepare Slack"))
    const saved = await submit(form, { signingSecret, userToken })
    assert.equal(saved.title, "Slack")
    assert.deepEqual(state.bodies, [{ id: state.ids[0], values: { signingSecret, userToken } }])
    assert.deepEqual(mutations(server), [save])
  }
)

test("duplicate Slack account IDs still prevent credential entry", native, async (t) => {
  const { state, request, open, entry } = await fixture(t, "slack")
  state.accounts.push(account(entry.id, "same"), account(entry.id, "same"))
  const form = await page(request, action(await open(), "Prepare Slack"))
  assert.deepEqual(form.fields, [])
  assert.deepEqual(state.ids, [])
})

test(
  "a rejected Gmail field clears credentials, labels the field and requires another confirmed submission",
  native,
  async (t) => {
    const { state, open, request, submit, server, entry } = await fixture(t, "gmail-imap")
    const form = await open()
    for (const title of ["Open 2-Step Verification", "Create App Password"]) {
      const jump = action(form, title)
      assert.equal((await request(line(jump))).ok, false)
    }
    state.post = () => ({
      status: 400,
      body: { code: "accountFieldInvalid", error: marker, details: { key: "appPassword" } }
    })
    const retry = await submit(form, { email: mail, appPassword: password })
    assert.match(retry.note, /App password/)
    const json = JSON.stringify(retry)
    for (const item of [marker, mail, password]) assert.ok(!json.includes(item))
    assert.ok(retry.fields.every((field) => field.value === ""))
    assert.equal(retry.fields[1].secret, true)
    assert.equal(retry.fields[0].secret, undefined)
    const post = action(retry, "Connect")
    assert.equal(post.confirmed, true)
    assert.equal((await request(line({ ...post, confirmed: false }))).ok, false)
    assert.deepEqual(mutations(server), [save])
    state.post = ({ id }) => ({
      status: 200,
      body: {
        ...account(entry.id, id),
        identity: mail,
        values: { email: mail },
        secretsSet: ["appPassword"]
      }
    })
    const saved = await submit(retry, { email: mail, appPassword: password })
    assert.equal(saved.title, "Gmail")
    assert.equal(state.bodies.length, 2)
    assert.ok(state.bodies.every((body) => body.id === state.ids[0]))
  }
)

test("arbitrary plugin errors remain unconfirmed and cannot be replayed", native, async (t) => {
  const { state, open, request, server } = await fixture(t, "gmail-imap")
  const form = await open()
  state.post = () => ({
    status: 400,
    body: { code: "accountFieldInvalid", error: marker, details: { key: marker } }
  })
  const input = action(form, "Connect")
  input.fields[0].value = mail
  input.fields[1].value = password
  const reply = await finish(request, input)
  assert.equal(reply.reason, "unconfirmed")
  assert.ok(!JSON.stringify(reply).includes(marker))
  assert.equal((await request(line(input))).ok, false)
  assert.deepEqual(mutations(server), [save])
})
