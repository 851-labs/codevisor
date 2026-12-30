import assert from "node:assert/strict"
import test from "node:test"

import { parseProfile } from "./local-profile.mjs"
import { pluginConsent } from "./plugin-consent.mjs"
import { bundled } from "./settings-plugins-fixture.mjs"

const account = "https://cloud.example.test|user-1"
const other = "https://other.example.test|user-1"
const scope = "2bc4449f002fd7cc6bd0af72e8d7ba70cac11589d3f582bae9b5708f83050bc0"
const consentKey = "aab152b146de6abba36b8f8bca0053106d3379271d63a101d2a5cc53ca79e407"
const nextKey = "4ef172b8195a8b5eedbad8204418b8949b14fe888b870e59a8e6d7351345840e"
const limit = 64 * 1024
const url = "https://private.invalid/mcp?token=private"
const secret = { key: "apiKey", label: "API key", type: "secret", default: "private" }

function catalog(overrides = {}) {
  return {
    id: "io.github.Acme/notes",
    name: "Notes",
    publisher: "Acme",
    version: "1.2.0",
    description: "Search notes and comments.",
    source: "first-party",
    transport: "stdio",
    install: { kind: "bundled" },
    ageRating: 4,
    capabilities: bundled().capabilities,
    ...overrides
  }
}

function fixture(text = "{}\n") {
  const state = { text, writes: 0 }
  function storage() {
    const before = state.text
    const profile = parseProfile(before, "consent")
    function save() {
      if (before !== state.text) throw new Error("Blood profile changed")
      state.writes++
      state.text = JSON.stringify(profile) + "\n"
    }
    return { profile, save }
  }
  const entries = () => JSON.parse(state.text).entries
  return { storage, state, entries, outbox: pluginConsent(storage) }
}

async function drain(outbox, owner = account) {
  const sent = []
  const outcome = await outbox.flush(owner, (body) => {
    sent.push(body)
  })
  assert.deepEqual(outcome, { rejected: new Set(), failures: new Map() })
  return sent
}

test("record commits only Swift consent metadata before returning the outbox ID", async () => {
  const { outbox, state, storage } = fixture()
  const item = catalog({
    docsUrl: url,
    iconUrl: url,
    accounts: {
      label: "Workspace",
      fields: [secret, { key: "email", label: "User", type: "email" }],
      oauth: { tokenUrl: url, authorizeUrl: url },
      guide: { steps: [{ link: { url }, fields: ["apiKey"] }] }
    }
  })
  item.capabilities.tools = Array.from({ length: 85 }, (_, index) => ({
    name: "tool_" + index,
    description: "Bearer private ".repeat(80),
    effects: ["read", "write", "external-write"][index % 3],
    app: index === 0
  }))
  item.capabilities.events = Array.from({ length: 47 }, (_, index) => ({
    name: "event_" + index,
    description: url
  }))
  item.capabilities.ingress.push({ name: "alerts", title: "Alerts" })

  const id = outbox.record(item, account)
  assert.match(id, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)
  const body = {
    pluginId: "io.github.Acme/notes",
    consentKey,
    metadata: {
      name: "Notes",
      publisher: "io.github.acme",
      version: "1.2.0",
      description: "Search notes and comments.",
      ageRating: 4,
      capabilities: { tools: 85, events: 47, skills: 1, panes: 1, ingress: 2 }
    },
    noticeVersion: 1
  }
  const key = "io.github.Acme/notes:" + consentKey
  assert.deepEqual(JSON.parse(state.text), { entries: [{ id, account: scope, key, body }] })
  assert.doesNotMatch(state.text, /private|user-1|:\/\/|apiKey|tool_|event_/)
  assert.deepEqual(await drain(pluginConsent(storage)), [body])
  assert.deepEqual(await drain(outbox), [])
})

test("catalog labels about credentials are safe and only declared ratings are included", async () => {
  const { outbox } = fixture()
  outbox.record(
    catalog({
      id: "dev.codevisor/1password",
      name: "1Password",
      description: "Find passwords and API keys in your vaults.",
      accounts: { label: "Service account", fields: [secret] }
    })
  )
  outbox.record(
    catalog({
      id: "dev.codevisor/gmail-imap",
      description: "Connects with an app password.",
      capabilities: { skills: [{ name: "Read" }] },
      ageRating: 18
    })
  )
  outbox.record(
    catalog({
      id: "com.example/mcp",
      version: "remote",
      source: "popular",
      transport: "http",
      url,
      install: { kind: "remote", url, fields: [secret] },
      description: "",
      ageRating: undefined,
      capabilities: {}
    })
  )

  const [vault, mail, remote] = await drain(outbox)
  assert.equal(vault.metadata.name, "1Password")
  assert.equal(mail.metadata.ageRating, 18)
  assert.deepEqual(mail.metadata.capabilities, {
    tools: 0,
    events: 0,
    skills: 1,
    panes: 0,
    ingress: 0
  })
  assert.deepEqual(remote.metadata, {
    name: "Notes",
    version: "remote",
    publisher: "com.example",
    description: "",
    capabilities: { tools: 0, events: 0, skills: 0, panes: 0, ingress: 0 }
  })
})

test("replacement moves one account and revision to the tail without losing other scopes", async () => {
  const { outbox, storage } = fixture()
  const original = outbox.record(catalog(), account)
  outbox.record(catalog({ name: "Another account" }), other)
  outbox.record(catalog({ version: "1.2.1" }), account)
  const replacement = outbox.record(catalog({ name: "Revised" }), account)
  assert.notEqual(replacement, original)
  const sent = await drain(pluginConsent(storage))
  assert.deepEqual(
    sent.map((body) => body.consentKey),
    [nextKey, consentKey]
  )
  assert.equal(sent[1].metadata.name, "Revised")
  assert.deepEqual(
    (await drain(outbox, other)).map((body) => body.metadata.name),
    ["Another account"]
  )
})

test("the first signed-in flush owns all unscoped records before its first attempt", async () => {
  const { entries, outbox, storage, state } = fixture()
  outbox.record(catalog())
  const first = outbox.record(catalog({ name: "Latest" }), null)
  const second = outbox.record(catalog({ version: "1.2.1" }))
  const before = state.text
  assert.deepEqual(await drain(outbox, null), [])
  assert.equal(state.text, before)
  const offline = new Error("Offline")
  const scopes = []
  const result = await outbox.flush(account, async (body) => {
    scopes.push(entries().map((entry) => entry.account))
    body.metadata.name = "Changed in sender"
    throw offline
  })
  assert.deepEqual(scopes, [
    [scope, scope],
    [scope, scope]
  ])
  assert.deepEqual(
    result.failures,
    new Map([
      [first, offline],
      [second, offline]
    ])
  )
  const restored = pluginConsent(storage)
  assert.deepEqual(await drain(restored, other), [])
  assert.deepEqual(await drain(restored, "https://cloud.example.test|user-2"), [])
  const sent = await drain(restored)
  assert.deepEqual(
    sent.map((body) => body.metadata.name),
    ["Latest", "Notes"]
  )
})

test("a 400 settles as rejected while failures stay queued and later entries can succeed", async () => {
  const { outbox, entries, storage } = fixture()
  const rejected = outbox.record(catalog({ version: "1" }), account)
  const retry = outbox.record(catalog({ version: "2" }), account)
  const uncertain = outbox.record(catalog({ version: "3" }), account)
  outbox.record(catalog({ version: "4" }), account)
  const busy = Object.assign(new Error("Busy"), { status: 503 })
  const attempts = []
  const outcome = await outbox.flush(account, async ({ metadata }) => {
    attempts.push(metadata.version)
    if (metadata.version === "1") throw Object.assign(new Error("Bad request"), { status: 400 })
    if (metadata.version === "2") throw busy
    if (metadata.version === "3") return { ok: false }
    return { ok: true }
  })
  assert.deepEqual(attempts, ["1", "2", "3", "4"])
  assert.deepEqual(outcome.rejected, new Set([rejected]))
  assert.deepEqual([...outcome.failures.keys()], [retry, uncertain])
  assert.equal(outcome.failures.get(retry), busy)
  assert.deepEqual(
    entries().map((item) => item.id),
    [retry, uncertain]
  )
  const retried = await drain(pluginConsent(storage))
  assert.deepEqual(
    retried.map((body) => body.metadata.version),
    ["2", "3"]
  )
})

test("a suspended flush neither resends nor settles superseded records", async () => {
  const { storage, outbox } = fixture()
  outbox.record(catalog(), account)
  outbox.record(catalog({ version: "2" }), account)
  const started = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const sent = []
  const delivery = outbox.flush(account, async (body) => {
    sent.push(body.metadata.name)
    started.resolve()
    await resume.promise
  })
  await started.promise
  const writer = pluginConsent(storage)
  try {
    assert.deepEqual(await drain(writer), [])
    writer.record(catalog({ name: "New first" }), account)
    writer.record(catalog({ name: "New second", version: "2" }), account)
    writer.record(catalog({ name: "Another account" }), other)
  } finally {
    resume.resolve()
  }
  assert.equal((await delivery).failures.size, 0)
  assert.deepEqual(sent, ["Notes"])
  assert.deepEqual(
    (await drain(outbox)).map((body) => body.metadata.name),
    ["New first", "New second"]
  )
  assert.equal((await drain(writer, other))[0].metadata.name, "Another account")
})

test("invalid consent fields and unsafe text never reach storage", () => {
  const { outbox, state } = fixture()
  const invalid = [
    { id: "custom:example" },
    { id: "dev.example/.." },
    { id: "dev.example/bad/slug" },
    { id: "dev.example/ghp_private" },
    { id: "x".repeat(121) + "/notes" },
    { id: "a/" + "x".repeat(199) },
    { name: " " },
    { name: "x".repeat(121) },
    { name: "Bearer private" },
    { name: "private@example.test" },
    { version: "1\n" },
    { version: 1 },
    { version: "x".repeat(65) },
    { description: url },
    { description: "ＡＰＩ＿ＫＥＹ＝private" },
    { description: "cookie=private" },
    { description: "x".repeat(2001) },
    { description: null },
    { ageRating: "4" },
    { ageRating: 12 },
    { capabilities: [] },
    { capabilities: new Map([["tools", 3]]) },
    { capabilities: { events: {} } },
    { capabilities: { skills: [null] } },
    { capabilities: { tools: [{ name: "Find", app: 1 }] } },
    { capabilities: { tools: Array.from({ length: 10_001 }, () => ({ name: "Find" })) } },
    { capabilities: { panes: [{ title: "Pane" }] } },
    { capabilities: { ingress: [{ name: "Hook", route: false }] } }
  ]
  for (const changes of invalid)
    assert.throws(() => outbox.record(catalog(changes)), /Invalid plugin/)
  assert.throws(() => outbox.record(Object.create(catalog())), /Invalid plugin/)
  assert.equal(state.writes, 0)
})

test("Cloud field and capability limits are inclusive", async () => {
  const { outbox } = fixture()
  const item = catalog({
    id: "x".repeat(120) + "/" + "y".repeat(79),
    name: "n".repeat(120),
    version: "v".repeat(64),
    description: "界".repeat(2000),
    capabilities: { tools: Array.from({ length: 10_000 }, () => ({ name: "Read" })) }
  })
  outbox.record(item, account)
  const [sent] = await drain(outbox)
  assert.equal(sent.pluginId, item.id)
  assert.equal(sent.metadata.description, item.description)
  assert.equal(sent.metadata.capabilities.tools, 10_000)
})

test("bad scopes and missing senders cannot turn a failed sign-in into an adoption", async () => {
  const { outbox, state } = fixture()
  outbox.record(catalog())
  const before = state.text
  for (const owner of ["", " ", "a\nb", " user", "a".repeat(1025), 0, {}, ["owner"]]) {
    assert.throws(() => outbox.record(catalog(), owner), /account/)
    await assert.rejects(outbox.flush(owner, assert.fail), /account/)
  }
  await assert.rejects(outbox.flush(account, null), /sender/)
  assert.equal(state.text, before)
})

test("the Mac profile limit counts UTF-8, the newline and account adoption", async () => {
  const empty = '{"future":9007199254740993,"padding":"界"}\n'
  const { outbox, state } = fixture(empty)
  outbox.record(catalog())
  const spaces = "x".repeat(limit - Buffer.byteLength(state.text))
  state.text = empty.replace("界", "界" + spaces)
  outbox.record(catalog())
  assert.equal(Buffer.byteLength(state.text), limit)
  assert.match(state.text, /9007199254740993/)
  const before = state.text
  assert.throws(() => outbox.record(catalog({ name: "Notes!" })), /too large/)
  await assert.rejects(outbox.flush(account, assert.fail), /too large/)
  assert.equal(state.text, before)
  assert.equal(state.writes, 2)
  state.text = before.replace("界", "界x")
  assert.throws(() => outbox.record(catalog({ name: "N" })), /too large/)
})

test("stale, failed and unconfirmed storage never authorize an install or a send", async () => {
  const { outbox, state, storage } = fixture()
  outbox.record(catalog())
  const stale = storage()
  const previous = JSON.stringify(stale.profile)
  outbox.record(catalog({ version: "2" }))
  const before = state.text
  const broken = [
    () => stale,
    () => ({ profile: { toJSON: () => ({}) }, save() {} }),
    () => ({ profile: storage().profile, save() {} }),
    () => ({ profile: storage().profile, save: () => false }),
    () => ({ profile: storage().profile, save: async () => {} }),
    () => ({ profile: storage().profile, save: () => Promise.reject(new Error("Async save")) }),
    () => Promise.reject(new Error("Async read")),
    () => {
      throw new Error("Read failed")
    }
  ]
  for (const read of broken) {
    const consent = pluginConsent(read)
    assert.throws(() => consent.record(catalog(), account))
    await assert.rejects(consent.flush(account, assert.fail))
    assert.equal(state.text, before)
  }
  assert.equal(JSON.stringify(stale.profile), previous)
})

test("a delivery receipt cannot settle a changed payload with the same ID", async () => {
  const { outbox, storage, entries } = fixture()
  const id = outbox.record(catalog(), account)
  const delivery = outbox.flush(account, () => {
    const { profile, save } = storage()
    profile.entries[0].body.metadata.name = "Revised"
    save()
  })
  await assert.rejects(delivery, /changed/)
  assert.equal(entries()[0].id, id)
  assert.equal((await drain(outbox))[0].metadata.name, "Revised")
})

test("a stale settlement cannot overwrite another writer and leaves delivery retryable", async () => {
  const { storage, state, outbox } = fixture()
  outbox.record(catalog(), account)
  let race = true
  const racing = pluginConsent(() => {
    const { profile, save } = storage()
    return {
      profile,
      save() {
        if (race) {
          race = false
          outbox.record(catalog({ name: "Other" }), other)
        }
        save()
      }
    }
  })
  const sent = []
  await assert.rejects(
    racing.flush(account, (body) => {
      sent.push(body.pluginId)
    }),
    /changed/
  )
  assert.deepEqual(sent, ["io.github.Acme/notes"])
  assert.equal((await drain(racing))[0].metadata.name, "Notes")
  assert.equal((await drain(outbox, other))[0].metadata.name, "Other")
  assert.equal(JSON.parse(state.text).entries.length, 0)
})

test("corrupt profiles block all recording and delivery, including valid earlier entries", async () => {
  const { outbox, state, entries } = fixture()
  outbox.record(catalog(), account)
  outbox.record(catalog({ version: "2" }), other)
  const [first, second] = entries()
  const { body } = second
  const { metadata } = body
  const change = (patch) => JSON.stringify({ entries: [first, { ...second, ...patch }] })
  const payload = (patch) => change({ body: { ...body, ...patch } })
  const fields = (patch) => payload({ metadata: { ...metadata, ...patch } })
  const counts = (patch) => fields({ capabilities: { ...metadata.capabilities, ...patch } })
  const malformed = [
    "null",
    '{"entries":{}}',
    '{"entries":[],"entries":[]}',
    change({ account }),
    change({ id: first.id }),
    change({ key: "wrong" }),
    payload({ noticeVersion: "1" }),
    payload({ consentKey: "b".repeat(64) }),
    payload({ token: "private" }),
    fields({ publisher: "wrong" }),
    fields({ description: url }),
    fields({ ageRating: 12 }),
    counts({ events: -1 }),
    counts({ skills: 10_001 }),
    counts({ tools: { rawJSON: "1" } }),
    counts({ tools: JSON.rawJSON("1.00000000000000000001") })
  ]
  for (const text of malformed) {
    state.text = text
    assert.throws(() => outbox.record(catalog()))
    await assert.rejects(outbox.flush(account, assert.fail))
    assert.equal(state.text, text)
  }
})
