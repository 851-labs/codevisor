import assert from "node:assert/strict"
import test from "node:test"

import { pluginAccountSetup } from "./settings-plugin-accounts.mjs"
import { bundled, createdAt, fake } from "./settings-plugins-fixture.mjs"
import { click, line, load, open, rejected } from "./settings-service-fixture.mjs"
import { settingsService } from "./settings-service.mjs"

const collection = "plugins/service%2Fa%20%3F%23%25/accounts"
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/
const token = "synthetic-input"
const email = "Example+Test@sample.invalid"
const password = "abcd efgh ijkl mnop"
const signingSecret = "abcd".repeat(8)
const userToken = "xoxp-synthetic"
const hidden = "private-metadata"
const returned = { title: "Plugin Details" }

function field(key, type = "secret", required = true) {
  return { key, type, required, label: hidden, placeholder: hidden, help: hidden }
}

function step(key) {
  return { title: hidden, detail: hidden, hint: hidden, fields: [key] }
}

function link(query) {
  const target = { title: hidden, url: "https://sample.invalid/create", query }
  return { title: hidden, detail: hidden, link: target }
}

function guided(fields, ...steps) {
  return { label: hidden, fields, guide: { title: hidden, summary: hidden, steps } }
}

function onePassword() {
  const spec = guided([field("serviceAccountToken")], link(), step("serviceAccountToken"))
  return fixture("1password", "1Password", spec)
}

function gmail() {
  const settings = link()
  settings.link.url += "?authuser={{fields.email}}"
  const fields = [field("email", "email"), field("appPassword")]
  const spec = guided(fields, step("email"), settings, settings, step("appPassword"))
  return fixture("gmail-imap", "Gmail", spec)
}

function slack() {
  const fields = [field("signingSecret"), field("userToken")]
  const app = link({ manifest_json: { request_url: "{{ingress.slack}}" } })
  return fixture("slack", "Slack", guided(fields, app, step("signingSecret"), step("userToken")))
}

function manual(...fields) {
  return fixture("issues", "Issues", { label: hidden, fields })
}

function post(body) {
  return { method: "POST", path: collection, status: 200, body }
}

function account(plugin, overrides = {}) {
  return {
    id: "existing",
    plugin,
    method: "fields",
    status: "ok",
    createdAt,
    label: "Studio",
    identity: hidden,
    values: {},
    secretsSet: ["serviceAccountToken"],
    ...overrides
  }
}

function fixture(slug, name, spec) {
  const { id, capabilities } = bundled()
  const catalogId = "dev.codevisor/" + slug
  const catalog = "plugins/catalog/dev.codevisor%2F" + slug
  const plugin = {
    id,
    title: name,
    kind: "managed",
    builtin: false,
    bundled: true,
    identity: { id, name, kind: "managed", createdAt, catalogId },
    updatedAt: createdAt,
    transport: "stdio",
    connectionState: "connected",
    enabled: true,
    hiddenHere: false,
    canEdit: true,
    canRemove: true,
    oauth: false,
    catalogVersion: "1.0.0",
    capabilities,
    toolCount: 2
  }
  const state = fake()
  const entry = {
    id: catalogId,
    name,
    publisher: "dev.codevisor",
    source: "first-party",
    install: { kind: "bundled" },
    version: "1.0.0",
    transport: "stdio",
    accounts: spec
  }
  const accounts = []
  state.data[collection] = { accounts }
  state.data[catalog] = entry
  state.secureFields = true
  state.blockedPublishers = () => []
  const byCatalogId = new Map([[catalogId, plugin]])
  state.inventory = async () => ({
    plugins: [plugin],
    byCatalogId,
    incomplete: false,
    eventsLocal: true
  })
  const get = state.get
  state.get = async (path) => {
    if (!path.startsWith(collection + "/") || !path.endsWith("/guide")) return get(path)
    state.reads.push(path)
    const accountId = path.slice(collection.length + 1, -6)
    state.guideId = accountId
    const result = { ...structuredClone(spec.guide), accountId }
    for (const item of result.steps) {
      item.fields ??= []
      if (item.link?.query) item.link = { title: hidden, url: "https://sample.invalid/?" + hidden }
    }
    state.resolve?.(result)
    return result
  }
  const details = () => ({ ...plugin, scope: "server", browser: undefined, eventsLocal: true })
  const button = () => pluginAccountSetup(state, details(), () => returned)
  const form = () => button().run()
  return { state, plugin, entry, spec, accounts, byCatalogId, button, form }
}

function redacted(page) {
  const text = JSON.stringify({ ...page, token: undefined })
  const sensitive =
    /private|synthetic|@|https?:|manifest|fields\.|ingress|abcd|xoxp|service\/a|dev\.codevisor|[\da-f]{8}-[\da-f]{4}-/i
  assert.equal(sensitive.test(text), false)
}

function secure(page, keys) {
  redacted(page)
  assert.deepEqual(
    page.fields.map((item) => item.key),
    keys
  )
  for (const item of page.fields) {
    assert.equal(item.value, "")
    assert.equal(item.secret, item.key !== "email")
    assert.equal(item.required, true)
  }
  assert.match(page.actions[0].confirm, /verification/)
}

async function panel({ state, button }) {
  const service = settingsService(
    { plugins: () => ({ title: "Details", actions: [button()] }) },
    state
  )
  const home = await load(service, { ...open, tab: "plugins" })
  assert.equal(home.actions[0].title, "Add Account…")
  return { service, page: await load(service, click(home, home.actions[0].id)) }
}

test("read-only, insecure, disabled, blocked and sign-in targets expose no setup action", () => {
  for (const change of [
    { write: undefined },
    { interactive: false },
    { secureFields: false },
    { secureFields: "true" },
    { blockedPublishers: () => ["dev.codevisor"] }
  ]) {
    const { state, button } = onePassword()
    Object.assign(state, change)
    assert.equal(button(), undefined)
    assert.deepEqual(state.reads, [])
  }
  for (const change of [
    { id: ".." },
    { builtin: true },
    { bundled: false },
    { transport: "http" },
    { oauth: true },
    { canEdit: false },
    { enabled: false },
    { hiddenHere: true },
    { hiddenHere: undefined },
    { connectionState: "expired" },
    { updatedAt: "invalid" }
  ]) {
    const { plugin, button } = onePassword()
    Object.assign(plugin, change)
    assert.equal(button(), undefined)
  }
  for (const slug of ["github", "linear", "sentry", "sentry-integration", "../issues"]) {
    const { button, state } = fixture(slug, "Issues", {})
    assert.equal(button(), undefined)
    assert.deepEqual(state.reads, [])
  }
})

test("1Password keeps the guide UUID and accepts a token only on the confirmed native action", async () => {
  const setup = onePassword()
  const { state, entry } = setup
  const { service, page } = await panel(setup)
  secure(page, ["serviceAccountToken"])
  assert.match(page.note, /every password/)
  assert.match(page.groups[0].rows[0].title, /Create a service account/)
  const id = state.guideId
  assert.match(id, uuid)
  const guide = collection + "/" + id + "/guide"
  assert.deepEqual(state.reads, ["plugins/catalog/dev.codevisor%2F1password", collection, guide])
  const fields = [{ key: "serviceAccountToken", value: "  " + token + " " }]
  const submit = click(page, page.actions[0].id, { fields })
  assert.deepEqual(service(line(submit)), rejected)
  assert.deepEqual(service(line(click(page, 0, { fields }))), rejected)
  assert.deepEqual(state.writes, [])
  state.reply = () => account(entry.id, { id })
  submit.confirmed = true
  const result = await load(service, submit)
  assert.equal(result.title, returned.title)
  redacted(result)
  assert.deepEqual(service(line(submit)), rejected)
  assert.equal(state.reads.at(-1), guide)
  assert.deepEqual(state.writes, [post({ id, values: { serviceAccountToken: token } })])
})

test("Gmail keeps the app password secure and sends no address on guide reads", async () => {
  const { state, entry, form } = gmail()
  const page = await form()
  secure(page, ["email", "appPassword"])
  assert.match(JSON.stringify(page.groups), /2-Step Verification/)
  const { change } = page.actions[0]
  await assert.rejects(change({ email: "invalid", appPassword: password }))
  await assert.rejects(change({ email, appPassword: token }))
  assert.deepEqual(state.writes, [])
  const id = state.guideId
  state.reply = () =>
    account(entry.id, {
      id,
      identity: email.toLowerCase(),
      values: { email },
      secretsSet: ["appPassword"]
    })
  const values = { email, appPassword: password }
  const result = await change({
    ...values,
    label: token,
    id: "other",
    accountId: "other",
    plugin: "other"
  })
  assert.deepEqual(result, returned)
  assert.deepEqual(state.writes[0].body, { id, values })
  assert.ok(state.reads.every((path) => !path.includes("Example")))
})

test("Slack requires separate webhook consent and never exposes a manifest or starts sign-in", async () => {
  const setup = slack()
  const { state, entry } = setup
  const { service, page } = await panel(setup)
  assert.match(page.actions[0].confirm, /Cloud/)
  const prepare = click(page, page.actions[0].id)
  assert.deepEqual(service(line(prepare)), rejected)
  assert.deepEqual(state.reads, [])
  const edit = await load(service, { ...prepare, confirmed: true })
  secure(edit, ["signingSecret", "userToken"])
  assert.deepEqual(state.writes, [])
  const id = state.guideId
  state.reply = () => account(entry.id, { id, secretsSet: ["signingSecret", "userToken"] })
  const fields = [
    { key: "signingSecret", value: signingSecret },
    { key: "userToken", value: userToken }
  ]
  redacted(await load(service, click(edit, edit.actions[0].id, { fields, confirmed: true })))
  assert.deepEqual(state.writes[0].body, { id, values: { signingSecret, userToken } })
  assert.ok(state.reads.every((path) => !/oauth|sign-in|ingress|cloud/.test(path)))
})

test("manual creation uses a trimmed public label and only declared typed values, without an ID", async () => {
  const setup = manual(
    field("url", "url"),
    field("apiKey"),
    field("team", "string", false),
    { ...field("port", "number"), min: 1, max: 65535 },
    field("tls", "boolean")
  )
  const { state, entry, form } = setup
  const page = await form()
  redacted(page)
  assert.equal(page.fields[0].key, "label")
  assert.ok(page.fields.slice(1).every((input) => input.secret && !input.value))
  const { change, confirm } = page.actions[0]
  assert.match(confirm, /Issues/)
  const values = { url: "https://sample.invalid", port: 443, tls: false }
  state.reply = () => account(entry.id, { label: "Lab", values, secretsSet: ["apiKey"] })
  const result = await change({
    id: "other",
    label: " Lab ",
    url: values.url + "/",
    team: " ",
    apiKey: " " + token,
    port: "443",
    tls: "false",
    values: { token: "other" }
  })
  assert.deepEqual(result, returned)
  assert.deepEqual(state.writes, [post({ label: "Lab", values: { ...values, apiKey: token } })])
  assert.ok(!state.reads.some((path) => path.endsWith("/guide")))
})

test("invalid, inherited, oversized or mislabeled inputs never reach the writer", async () => {
  const { state, form } = manual(field("token"), field("url", "url", false))
  const { change } = (await form()).actions[0]
  for (const inputs of [
    {},
    Object.create({ token }),
    { token: " " },
    { token: 7 },
    { token: "x\ny" },
    { token: "界".repeat(1400) },
    { token, label: "Lab " + token },
    { token, label: email },
    { token, label: "Bearer fake" },
    { token, url: "https://user@sample.invalid/" },
    { token, url: "http://sample.invalid/" },
    { token, url: "https://sample.invalid/?key=value" }
  ])
    await assert.rejects(change(inputs), /confirm/)
  assert.deepEqual(state.writes, [])
})

async function unavailable(setup) {
  const page = await setup.form()
  redacted(page)
  assert.ok(page.note)
  assert.equal(page.fields, undefined)
  assert.equal(page.actions, undefined)
  assert.deepEqual(await page.back(), returned)
  assert.deepEqual(setup.state.writes, [])
}

test("unsupported fields or OAuth specs cannot be treated as a manual account", async () => {
  for (const invalid of [
    field("__proto__"),
    field("constructor"),
    field("label"),
    field("id"),
    field("accountId"),
    field("token", "string"),
    field("host", "machine"),
    field("bad key"),
    { ...field("token"), default: hidden },
    { ...field("token"), generated: true },
    { ...field("token"), when: { key: "team", op: "eq", value: "Lab" } }
  ])
    await unavailable(manual(invalid))
  await unavailable(manual(field("token"), field("token")))
  await unavailable(manual(...Array.from({ length: 12 }, (_, i) => field("entry" + i))))
  const setup = manual(field("token"))
  setup.spec.oauth = { provider: hidden }
  await unavailable(setup)
  assert.equal(setup.state.reads.length, 1)
})

test("a guide must belong to this setup and match its spec before accepting input", async () => {
  for (const resolve of [
    (guide) => Object.assign(guide, { accountId: "existing" }),
    (guide) => Object.assign(guide.steps[1], { fields: ["different"] }),
    (guide) => Object.assign(guide.steps[0].link, { url: "file:///private" }),
    (guide) => guide.steps.pop(),
    () => {
      throw new Error(hidden)
    }
  ]) {
    const setup = onePassword()
    setup.state.resolve = resolve
    await unavailable(setup)
  }
  const setup = onePassword()
  setup.spec.guide.steps[0] = link({ url: "{{ingress.other}}" })
  await unavailable(setup)
  assert.equal(setup.state.guideId, undefined)
})

test("account labels, identities and IDs cannot select another account", async () => {
  const exposed = { values: { serviceAccountToken: token } }
  for (const invalid of [exposed, { secretsSet: ["other"] }, { plugin: "other" }]) {
    const wrong = onePassword()
    wrong.accounts.push(account(wrong.entry.id, invalid))
    await unavailable(wrong)
  }
  const setup = manual(field("token"))
  const { state, entry, accounts, form } = setup
  accounts.push(account(entry.id, { identity: "Development", secretsSet: ["token"] }))
  const page = await form()
  redacted(page)
  assert.doesNotMatch(JSON.stringify(page), /Studio|Development|existing/)
  for (const label of ["STUDIO", " development ", "Existing"])
    await assert.rejects(page.actions[0].change({ label, token }))
  assert.deepEqual(state.writes, [])
  accounts.push(
    account(entry.id, { id: "additional", label: "Development", secretsSet: ["token"] })
  )
  await unavailable(setup)
  const mail = gmail()
  mail.accounts.push(
    account(mail.entry.id, { identity: email.toLowerCase(), secretsSet: ["appPassword"] })
  )
  await assert.rejects((await mail.form()).actions[0].change({ email, appPassword: password }))
  assert.deepEqual(mail.state.writes, [])
})

test("the save rechecks the installation, publisher, catalog, guide, account list and permissions", async () => {
  for (const mutate of [
    ({ state }) => Object.assign(state, { secureFields: false }),
    ({ state }) => Object.assign(state, { blockedPublishers: () => ["DEV.Codevisor"] }),
    ({ state }) => Object.assign(state, { inventory: () => Promise.reject(new Error(hidden)) }),
    ({ byCatalogId }) => byCatalogId.clear(),
    ({ byCatalogId, entry }) => byCatalogId.set(entry.id, null),
    ({ plugin }) => Object.assign(plugin.identity, { createdAt: "2025-01-01T00:00:00Z" }),
    ({ plugin }) => Object.assign(plugin, { hiddenHere: true }),
    ({ plugin }) => Object.assign(plugin, { enabled: false }),
    ({ plugin }) => Object.assign(plugin, { updatedAt: "2026-01-03T00:00:00Z" }),
    ({ entry }) => Object.assign(entry, { version: "2" }),
    ({ entry }) => Object.assign(entry, { id: "dev.codevisor/different" }),
    ({ entry }) => Object.assign(entry.install, { kind: "remote" }),
    ({ spec }) => Object.assign(spec.fields[0], { type: "string" }),
    ({ spec }) => Object.assign(spec.fields[0], { placeholder: "changed" }),
    ({ spec }) => Object.assign(spec, { oauth: {} }),
    ({ state }) => {
      state.resolve = (guide) => {
        guide.steps[0].link.url += "/new"
      }
    },
    ({ entry, accounts }) => accounts.push(account(entry.id, { label: "Other", identity: "Two" })),
    ({ accounts }) => Object.assign(accounts[0], { identity: "changed" })
  ]) {
    const setup = onePassword()
    setup.accounts.push(account(setup.entry.id, { id: "previous" }))
    const page = await setup.form()
    mutate(setup)
    await assert.rejects(page.actions[0].change({ serviceAccountToken: token }), /confirm/)
    assert.deepEqual(setup.state.writes, [])
  }
})

test("reopening or leaving setup retires the prior form even during verification", async () => {
  const { state, button } = onePassword()
  const { run } = button()
  const first = await run()
  const values = { serviceAccountToken: token }
  const pending = first.actions[0].change(values)
  const reopening = run()
  await assert.rejects(pending)
  const current = await reopening
  await assert.rejects(first.actions[0].change(values))
  assert.deepEqual(await current.back(), returned)
  await assert.rejects(current.actions[0].change(values))
  assert.deepEqual(state.writes, [])
})

test("an unclear or mismatched receipt never reports success or resends credentials", async () => {
  for (const override of [
    { id: "wrong" },
    { plugin: "other" },
    { method: "oauth2" },
    { status: "reauthorize" },
    { values: { serviceAccountToken: token } },
    { secretsSet: [] },
    undefined
  ]) {
    const { state, entry, form } = onePassword()
    const { change } = (await form()).actions[0]
    state.reply = () => {
      if (!override) throw new Error(hidden)
      return account(entry.id, { id: state.guideId, ...override })
    }
    const submit = () => change({ serviceAccountToken: token })
    await assert.rejects(
      submit(),
      (error) => !error.message.includes(hidden) && !error.message.includes(token)
    )
    await assert.rejects(submit(), /confirm/)
    assert.equal(state.writes.length, 1)
  }
})
