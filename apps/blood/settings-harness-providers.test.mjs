import assert from "node:assert/strict"
import { test } from "node:test"

import { harnessProviders } from "./settings-harness-providers.mjs"
import { click, load, open } from "./settings-service-fixture.mjs"
import { settingsService } from "./settings-service.mjs"

const pi = "harnesses/pi/providers"
const profiles = "harnesses/opencode/accounts"
const providers = "harnesses/opencode/accounts/work/providers"
const profile = {
  id: "work",
  harnessId: "opencode",
  profileKind: "managed",
  label: "Private profile",
  authState: "authenticated",
  isActive: false,
  canLogin: true,
  canLogout: true
}

function fixture(data, options = {}) {
  const f = {
    id: "pi",
    title: "Pi Providers",
    info: { kind: "local", id: "server", machineId: "machine" },
    back: () => ({ title: "Accounts", groups: [] }),
    reads: [],
    writes: [],
    refreshes: 0,
    async get(path) {
      f.reads.push(path)
      if (!Object.hasOwn(data, path)) throw new Error("Private failure at /home/user")
      return structuredClone(data[path])
    },
    write(...args) {
      f.writes.push(args)
    },
    refresh() {
      f.refreshes++
    },
    ...options
  }
  return f
}

function openCode(data) {
  return fixture(data, { id: "opencode", accountId: "work", title: "Work Providers" })
}

function rows(page) {
  return page.groups.flatMap((group) => group.rows)
}

function action(page, title) {
  return page.actions.find((item) => item.title === title)
}

function catalog(count) {
  return Array.from({ length: count }, (_, i) => ({
    id: "item-" + i,
    name: "Provider " + i,
    methods: ["api_key"]
  }))
}

test("Pi distinguishes supported methods from configured connections and reloads on demand", async () => {
  const data = {
    [pi]: [
      { id: "openai", name: "OpenAI", methods: ["api_key"] },
      { id: "anthropic", name: "Anthropic", methods: ["oauth", "api_key"], credentialType: "oauth" }
    ]
  }
  const f = fixture(data)
  const first = await harnessProviders(f)
  assert.deepEqual(first.groups, [
    {
      title: "Configured",
      rows: [
        {
          title: "Anthropic",
          value: "Provider Account",
          detail: "Supported methods · Provider Account, API Key"
        }
      ]
    },
    {
      title: "Not configured",
      rows: [{ title: "OpenAI", detail: "Supported methods · API Key" }]
    }
  ])
  data[pi][0].credentialType = "api_key"
  const updated = await action(first, "Refresh").run()
  assert.equal(updated.groups.length, 1)
  assert.equal(rows(updated)[0].value, "API Key")
  assert.equal(updated.back().title, "Accounts")
  assert.deepEqual(f.reads, [pi, pi])
  assert.equal(f.refreshes, 1)
  assert.deepEqual(f.writes, [])
})

test("OpenCode projects only safe metadata through the settings service for the selected profile", async () => {
  const method = {
    id: "0",
    type: "oauth",
    label: "Private label",
    prompts: [{ type: "text", key: "key", message: "Private", defaultValue: "Private default" }]
  }
  const f = openCode({
    [profiles]: [{ ...profile, id: "other", isActive: true }, profile],
    [providers]: [
      {
        id: "openai",
        name: "OpenAI",
        methods: [method, method, { ...method, type: "api" }],
        credentialType: "api",
        headers: { Authorization: "Private" },
        accountLabel: "Private account",
        models: [{ name: "Private model" }],
        path: "/home/user"
      },
      { id: "amazon-bedrock", name: "Amazon Bedrock", methods: [], credentialType: "wellknown" },
      {
        id: "claude-agent",
        name: "Claude Agent",
        methods: [method],
        credentialType: "oauth",
        accountLabel: "Unavailable on this machine"
      }
    ]
  })
  const service = settingsService({ harnesses: harnessProviders }, f)
  const page = await load(service, { ...open, tab: "harnesses" })
  assert.equal(page.title, "Work Providers")
  assert.deepEqual(
    rows(page).map(({ title, value, detail }) => [title, value, detail]),
    [
      ["OpenAI", "API Key", "Supported methods · Provider Account, API Key"],
      ["Amazon Bedrock", "External Credential", "Supported methods · None reported"],
      ["Claude Agent", "Provider Account", "Unavailable on this machine"]
    ]
  )
  assert.doesNotMatch(JSON.stringify(page), /Private|Authorization|\/home|prompt|models/i)
  assert.deepEqual(page.fields, [])
  assert.ok(rows(page).every((row) => !row.actions.length))
  assert.deepEqual(
    page.actions.map((button) => button.title),
    ["Refresh"]
  )
  assert.equal((await load(service, click(page, 0))).title, "Accounts")
  assert.deepEqual(f.reads, [profiles, providers, profiles])
  assert.deepEqual(f.writes, [])
})

test("removed, ambiguous or foreign profiles never fall back to the active account", async () => {
  for (const accounts of [[], [profile, profile], [{ ...profile, harnessId: "pi" }]]) {
    const f = openCode({ [profiles]: accounts })
    const page = await harnessProviders(f)
    assert.match(page.note, /profile is no longer available/)
    assert.deepEqual(rows(page), [])
    assert.deepEqual(f.reads, [profiles])
    assert.equal(page.back().title, "Accounts")
  }
})

test("a profile removed during loading or before paging or refresh hides the entire catalog", async () => {
  const data = {
    [profiles]: [profile],
    get [providers]() {
      data[profiles] = []
      return catalog(201)
    }
  }
  const f = openCode(data)
  const stale = await harnessProviders(f)
  assert.match(stale.note, /profile is no longer available/)
  assert.deepEqual(rows(stale), [])

  const current = { [profiles]: [profile], [providers]: catalog(201) }
  const client = openCode(current)
  const page = await harnessProviders(client)
  current[profiles] = []
  for (const button of ["More", "Refresh"]) {
    const next = await action(page, button).run()
    assert.match(next.note, /profile is no longer available/)
    assert.deepEqual(rows(next), [])
  }
  assert.equal(client.reads.filter((path) => path === providers).length, 1)
})

test("a failed provider request distinguishes a removed profile from a temporary failure", async () => {
  const data = {
    [profiles]: [profile],
    get [providers]() {
      data[profiles] = []
      throw new Error("Private error at /Users/example")
    }
  }
  const removed = await harnessProviders(openCode(data))
  assert.match(removed.note, /profile is no longer available/)
  assert.doesNotMatch(JSON.stringify(removed), /Private|Users/)

  const current = { [profiles]: [profile] }
  const failed = await harnessProviders(openCode(current))
  assert.match(failed.note, /Try refreshing/)
  current[providers] = [{ id: "openai", name: "OpenAI", methods: [] }]
  const recovered = await action(failed, "Refresh").run()
  assert.equal(rows(recovered)[0].title, "OpenAI")
})

test("paging crosses configuration groups within service limits and refresh handles a shorter list", async () => {
  const data = { [pi]: catalog(401) }
  data[pi][400].credentialType = "oauth"
  const f = fixture(data)
  const service = settingsService({ harnesses: harnessProviders }, f)
  const first = await load(service, { ...open, tab: "harnesses" })
  const second = await load(service, click(first, action(first, "More").id))
  const last = await load(service, click(second, action(second, "More").id))
  assert.deepEqual(
    [first, second, last].map((page) => rows(page).length),
    [200, 200, 1]
  )
  const names = [first, second, last].flatMap(rows).map((row) => row.title)
  assert.equal(new Set(names).size, 401)
  assert.equal(names[0], "Provider 400")
  assert.equal(action(last, "More"), undefined)
  const previous = await load(service, click(last, 0))
  assert.deepEqual(previous.groups, second.groups)
  assert.deepEqual(f.reads, [pi])
  data[pi] = []
  const empty = await load(service, click(previous, action(previous, "Refresh").id))
  assert.equal(rows(empty)[0].title, "No providers found")
  assert.equal((await load(service, click(empty, 0))).title, "Accounts")
})

test("unsafe labels, unknown types and extra fields cannot supply panel text or fake a connection", async () => {
  const names = [
    "/Users/me",
    "C:\\home",
    "Authorization: abc",
    "Bearer abc",
    "sk-abc",
    "a\nb",
    "x".repeat(257)
  ]
  const data = names.map((name, index) => ({
    id: "private-" + index,
    name,
    credentialType: "api",
    methods: ["api", "Private method"],
    detail: "Private detail"
  }))
  const page = await harnessProviders(fixture({ [pi]: data }, { title: "/private/profile" }))
  assert.equal(page.title, "Pi Providers")
  assert.equal(page.groups[0].title, "Status unknown")
  assert.equal(rows(page).length, names.length)
  for (const row of rows(page))
    assert.deepEqual(row, {
      title: "Unnamed provider",
      detail: "Supported methods · None reported"
    })
})

test("transport failures and malformed responses give a safe retry distinct from an empty catalog", async () => {
  const data = {}
  const f = fixture(data)
  let page = await harnessProviders(f)
  for (const result of [{ piProviders: [] }, [null], []]) {
    assert.equal(page.note, "Couldn’t load providers on this machine. Try refreshing.")
    assert.deepEqual(rows(page), [])
    data[pi] = result
    page = await action(page, "Refresh").run()
  }
  assert.equal(rows(page)[0].title, "No providers found")
})

test("management, local server and harness scope are required before any read", async () => {
  for (const options of [
    { write: undefined },
    { info: { kind: "remote", id: "server" } },
    { id: "codex" },
    { accountId: "work" },
    { id: "opencode" },
    { id: "opencode", accountId: "../other" }
  ]) {
    const f = fixture({}, options)
    await assert.rejects(harnessProviders(f), /unavailable|server changed|Invalid provider/)
    assert.deepEqual(f.reads, [])
  }
})

test("a changed machine invalidates the panel before refresh or an in-flight result can be shown", async () => {
  const f = fixture({ [pi]: [] })
  const page = await harnessProviders(f)
  f.info.machineId = "another"
  await assert.rejects(async () => action(page, "Refresh").run(), /server changed/)
  assert.deepEqual(f.reads, [pi])
  assert.equal(f.refreshes, 0)

  const client = openCode({
    get [profiles]() {
      client.info.id = "another"
      return [profile]
    }
  })
  await assert.rejects(harnessProviders(client), /server changed/)
  assert.deepEqual(client.reads, [profiles])
})
