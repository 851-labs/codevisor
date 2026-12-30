import assert from "node:assert/strict"
import test from "node:test"

import { pluginInstallFields } from "./plugin-install-fields.mjs"
import { click, load, open } from "./settings-service-fixture.mjs"
import { settingsService } from "./settings-service.mjs"

const url = "https://example.invalid/mcp"
const bundled = {
  id: "dev.example/alerts",
  publisher: "dev.example",
  name: "Alerts",
  version: "1.0.0",
  description: "Synthetic alerts",
  capabilities: { tools: [], skills: [], events: [], panes: [], ingress: [] },
  source: "first-party",
  transport: "stdio",
  install: { kind: "bundled" }
}

function remote(fields = [], endpoint = url) {
  return {
    ...bundled,
    source: "popular",
    transport: "http",
    url: endpoint,
    install: { kind: "remote", url: endpoint, fields }
  }
}

function packaged(fields, overrides = {}) {
  return {
    ...bundled,
    source: "popular",
    install: {
      kind: "package",
      registryType: "npm",
      command: "npx",
      args: ["-y", "@example/weather@1.2.0"],
      fields,
      ...overrides
    }
  }
}

function field(key, type = "string", extra = {}) {
  return { key, label: key.split(":")[1], type, required: true, ...extra }
}

function input({ fields }, ...values) {
  return Object.fromEntries(fields.map(({ key }, i) => [key, values[i] ?? ""]))
}

test("bundled account setup stays separate from install, including credential fields", () => {
  const accounts = {
    label: "Alerts",
    fields: [{ key: "token", type: "secret", label: "Account token", required: true }]
  }
  for (const item of [bundled, { ...bundled, accounts }, remote()]) {
    const form = pluginInstallFields(item, false)
    assert.deepEqual(form.fields, [])
    assert.deepEqual(form.values({}), {})
    assert.throws(() => form.values({ token: "synthetic" }))
  }
})

test("a confirmed settings write maps secure inputs and sparse argument indices to server keys", async () => {
  const item = packaged(
    [
      field("env:WEATHER_KEY", "secret", { help: "private help", placeholder: "private hint" }),
      field("env:WEATHER_REGION", "string", { required: false, default: "eu" }),
      field("arg:1", "string", { label: "cache directory" })
    ],
    { args: ["-y", "@example/weather@1.2.0", "serve", "--root", "${arg:1}"] }
  )
  const form = pluginInstallFields(item, true)
  const writes = []
  function change(values) {
    writes.push({ values: form.values(values) })
    return { title: "Installed" }
  }
  const plugins = () => ({
    title: "Install",
    fields: form.fields,
    actions: [{ title: "Install", confirm: "Install plugin?", change }]
  })
  const service = settingsService({ plugins }, { secureFields: true, write: () => {} })
  const page = await load(service, { ...open, tab: "plugins" })
  const [key, region, directory] = page.fields
  assert.equal(key.secret, true)
  assert.equal(key.value, "")
  assert.equal(key.required, true)
  assert.equal(region.value, "eu")
  assert.equal(region.required, false)
  assert.equal(directory.title, "cache directory")
  assert.doesNotMatch(JSON.stringify(page), /private/)
  key.value = " synthetic-key "
  directory.value = "/synthetic/cache"
  const saved = await load(service, click(page, page.actions[0].id, { confirmed: true }))
  assert.doesNotMatch(JSON.stringify([saved, form.fields]), /synthetic-key/)
  assert.deepEqual(writes, [
    {
      values: {
        "env:WEATHER_KEY": "synthetic-key",
        "env:WEATHER_REGION": "eu",
        "arg:1": "/synthetic/cache"
      }
    }
  ])
})

test("headers keep exact case, require secure input and omit blank optional values", () => {
  const item = remote([
    field("header:Authorization", "secret"),
    field("header:X-Region", "string", { required: false })
  ])
  const form = pluginInstallFields(item, true)
  assert.ok(form.fields.every(({ secret, value }) => secret && value === ""))
  assert.deepEqual(form.values(input(form, " Bearer sample ", " ")), {
    "header:Authorization": "Bearer sample"
  })
  assert.throws(() => form.values(input(form, "Bearer sample", "🌊")))
  assert.throws(() => form.values(input(form, "Bearer sample\r\nInjected: value")))
})

test("sensitive names cannot downgrade secure input or supply a credential default", () => {
  for (const item of [
    remote([field("header:X-Custom")]),
    packaged([field("env:WEATHER_KEY")]),
    packaged([field("env:DATA", "secret")]),
    packaged([field("env:DATA", "string", { label: "Access token" })])
  ]) {
    for (const support of [false, undefined, 1, "true"])
      assert.equal(pluginInstallFields(item, support), undefined)
    const form = pluginInstallFields(item, true)
    assert.equal(form.fields[0].secret, true)
    item.install.fields[0].default = "synthetic"
    assert.equal(pluginInstallFields(item, true), undefined)
  }
})

test("public defaults and choice hints reject credential-like catalog text", () => {
  const choices = [{ value: "sample", label: "sample" }]
  const privateChoice = [{ value: "sk_test_sample", label: "sk_test_sample" }]
  for (const definition of [
    field("env:MODE", "string", { default: "sk_test_sample" }),
    field("env:MODE", "choice", { choices: privateChoice }),
    field("env:TOKEN", "choice", { choices }),
    field("env:MODE", "choice", { choices, default: "other" })
  ])
    assert.equal(pluginInstallFields(packaged([definition]), true), undefined)
})

test("typed registry fields accept server values as strings, including zero and false", () => {
  const choices = ["fast", "slow"].map((value) => ({ label: value, value }))
  const item = packaged(
    [
      field("env:MODE", "choice", { choices, default: "fast" }),
      field("env:VERBOSE", "boolean", { default: false }),
      field("env:LIMIT", "number", { min: 0, max: 2, default: 0 })
    ],
    { registryType: "pypi", command: "uvx", args: ["weather==1.2.0"] }
  )
  const form = pluginInstallFields(item, false)
  assert.match(form.fields[0].placeholder, /fast.*slow/)
  assert.deepEqual(form.values({}), {
    "env:MODE": "fast",
    "env:VERBOSE": "false",
    "env:LIMIT": "0"
  })
  assert.deepEqual(form.values(input(form, " slow ", "true", "2")), {
    "env:MODE": "slow",
    "env:VERBOSE": "true",
    "env:LIMIT": "2"
  })
  choices.push({ value: "new", label: "new" })
  for (const entries of [
    ["new"],
    ["fast", "yes"],
    ["", "", "-1"],
    ["", "", "3"],
    ["", "", "Infinity"],
    ["", "", "NaN"]
  ])
    assert.throws(() => form.values(input(form, ...entries)))
})

test("invalid submissions reject unknown, missing, non-string and unsafe text without echoing it", () => {
  const form = pluginInstallFields(
    packaged([field("env:TOKEN", "secret")], {
      registryType: "oci",
      command: "docker",
      args: ["run", "-i", "--rm", "-e", "TOKEN", "example"]
    }),
    true
  )
  const sample = "synthetic-sensitive-value"
  for (const invalid of [
    null,
    [],
    {},
    { "env:TOKEN": sample },
    { ...input(form, sample), extra: sample },
    ...[
      false,
      0,
      {},
      " ",
      sample + "\u0000",
      sample + "\u202e",
      sample + "\ud800",
      "é".repeat(2049)
    ].map((value) => input(form, value))
  ]) {
    assert.throws(
      () => form.values(invalid),
      (error) => {
        assert.doesNotMatch(error.message, /synthetic-sensitive-value/)
        return true
      }
    )
  }
  const limit = "é".repeat(2048)
  assert.deepEqual(form.values(input(form, limit)), { "env:TOKEN": limit })
})

test("unsupported or inconsistent catalog definitions do not offer installation", () => {
  for (const item of [
    null,
    {},
    { ...bundled, publisher: "other" },
    { ...bundled, id: "dev.example/../alerts" },
    { ...bundled, providerType: "unsupported" },
    { ...bundled, hidden: true },
    { ...bundled, source: "hidden" },
    { ...bundled, source: "popular" },
    { ...bundled, transport: "http" },
    { ...bundled, install: { kind: "bundled", fields: [field("env:TOKEN")] } },
    { ...bundled, install: { kind: "custom" } },
    { ...remote(), url: url + "/changed" },
    { ...remote(), accounts: {} },
    remote(null),
    remote([], "http://example.invalid"),
    remote([], "https://a:b@example.invalid"),
    remote([], url + "?token=test"),
    remote([], url + "#test"),
    packaged(undefined),
    packaged([], { registryType: "unknown" }),
    packaged([], { args: [1] }),
    packaged([], { command: "" }),
    packaged(Array.from({ length: 13 }, (_, index) => field("env:F" + index)))
  ])
    assert.equal(pluginInstallFields(item, true), undefined)
})

test("rejects ambiguous, hidden, unsupported and invalid fields as a whole", () => {
  for (const invalid of [
    null,
    field("header:X-Api-Key"),
    field("env:__proto__"),
    field("env:constructor"),
    field("env:BAD:NAME"),
    field("env:GOOD"),
    field("env:FIELD", "machine"),
    field("env:FIELD", "hidden"),
    field("env:FIELD", "choice", { choices: [] }),
    field("env:FIELD", "number", { min: 1, max: 0 }),
    field("env:FIELD", "boolean", { default: "yes" }),
    ...[
      { hidden: true },
      { generated: true },
      { when: {} },
      { required: 1 },
      { secret: true },
      { default: "Bearer synthetic" },
      { capability: "local" },
      { choices: [] }
    ].map((extra) => field("env:FIELD", "string", extra))
  ])
    assert.equal(pluginInstallFields(packaged([field("env:GOOD"), invalid]), true), undefined)
  for (const fields of [
    [field("header:X-Key"), field("header:x-key")],
    [field("env:KEY")],
    [field("header:Bad Name")],
    [field("header:Host")]
  ])
    assert.equal(pluginInstallFields(remote(fields), true), undefined)
})

test("command arguments require a unique matching placeholder and cannot hold secrets", () => {
  const arg = field("arg:0", "string", { label: "directory" })
  const placeholder = "${arg:0}"
  for (const [fields, args] of [
    [[arg], []],
    [[], [placeholder]],
    [[arg], [placeholder, placeholder]],
    [[arg], ["--dir=" + placeholder]],
    [[arg], ["--api-key", placeholder]],
    [[arg], ["${arg:1}"]],
    [[{ ...arg, type: "secret" }], [placeholder]],
    [[{ ...arg, label: "password" }], [placeholder]]
  ])
    assert.equal(
      pluginInstallFields(packaged(fields, { args: ["-y", "example", ...args] }), true),
      undefined
    )
})
