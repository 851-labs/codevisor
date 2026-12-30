import assert from "node:assert/strict"
import { test } from "node:test"

import { harnessProviders } from "./settings-harness-providers.mjs"
import { click, finish, line, load, open, rejected } from "./settings-service-fixture.mjs"
import { settingsService } from "./settings-service.mjs"

const profiles = "harnesses/opencode/accounts"
const pi = "harnesses/pi/providers"
const providers = profiles + "/sample/providers"
const flowId = "synthetic-flow"
const piFlow = "harnesses/pi/auth-flows/" + flowId
const profileFlow = "harnesses/opencode/auth-flows/" + flowId
const url = "https://auth.openai.com/oauth/authorize?state=synthetic"
const oauth = { type: "oauth", id: "0", label: "Browser", prompts: [] }
const key = { type: "api", id: "key", label: "API Key", prompts: [] }

function fixture(id = "pi") {
  const profile = {
    id: "sample",
    profileKind: "managed",
    label: "Synthetic",
    isActive: false,
    harnessId: id
  }
  const info = { kind: "local", id: "server", machineId: "machine", version: "sample" }
  const name = id === "pi" ? "Pi" : "OpenCode"
  const harness = {
    id,
    source: "registry",
    name,
    enabled: true,
    readiness: { state: "ready", version: "one" }
  }
  const provider = { id: "openai", name: "OpenAI", methods: id === "pi" ? ["oauth"] : [oauth] }
  const account = id === "opencode" ? { accountId: "sample" } : {}
  const f = {
    info,
    id,
    authAvailable: true,
    secureFields: true,
    ...account,
    profile,
    provider,
    harness,
    items: [provider],
    reads: [],
    writes: [],
    server: { ...info },
    flow: { id: flowId, providerId: provider.id, state: "running", ...account },
    back: () => ({ title: "Harness", groups: [] }),
    refresh() {},
    async get(path) {
      f.reads.push(path)
      const data = {
        info: f.server,
        [profiles]: [profile],
        "harnesses?include=lifecycle": [harness],
        [pi]: f.items,
        [providers]: f.items,
        [piFlow]: f.flow,
        [profileFlow]: f.flow
      }
      if (!Object.hasOwn(data, path)) throw new Error("Synthetic failure")
      return structuredClone(data[path])
    },
    async write(...args) {
      f.writes.push(args)
      if (f.reply) return f.reply(...args)
      return args[0] === "POST" ? structuredClone(f.flow) : undefined
    }
  }
  return f
}

function rows(page) {
  return page.groups.flatMap((group) => group.rows)
}

function action(page, title) {
  const button = page.actions.find((item) => item.title === title)
  assert.ok(button, "Expected " + title)
  if (button.change) assert.ok(button.confirm?.trim())
  return button
}

async function form(f) {
  const page = await harnessProviders(f)
  return rows(page)[0].actions[0].run()
}

async function begin(f) {
  return action(await form(f), "Sign In").change({})
}

function terminal(page) {
  for (const property of ["authUrl", "authPending", "observe", "fields"])
    assert.equal(Object.hasOwn(page, property), false)
  assert.doesNotMatch(JSON.stringify(page), /synthetic-flow|https:|fake-input|private/i)
}

function pending(page) {
  assert.equal(page.authPending, true)
  assert.equal(page.back, undefined)
  assert.equal(action(page, "Cancel Sign-In").authCancel, true)
  if (page.authUrl) assert.ok(page.actions.length < 6)
  if (page.fields?.length) assert.equal(page.observe, undefined)
  else assert.equal(typeof page.observe, "function")
  const { authUrl: _url, ...panel } = page
  assert.doesNotMatch(JSON.stringify(panel), /synthetic-flow|https:|fake-input|private/i)
}

test("machine defaults restrict discovery and replacement to provider accounts", async () => {
  for (const id of ["pi", "opencode"]) {
    const f = fixture(id)
    f.profile.profileKind = "default"
    const api = id === "pi" ? "api_key" : key
    f.provider.methods.push(api)
    f.items.push({ id: "other", name: "Other", methods: [api] })
    f.items.push({ ...f.provider, name: "Héllo", id: "third", credentialType: "oauth" })
    const page = await harnessProviders(f)
    assert.deepEqual(
      rows(page).map((item) => item.title),
      ["Héllo", "OpenAI"]
    )
    assert.doesNotMatch(JSON.stringify(page), /API Key/i)
    const filtered = await action(page, "Search").run({ search: "  HELLO " })
    assert.deepEqual(
      rows(filtered).map((item) => item.title),
      ["Héllo"]
    )
    assert.equal(f.reads.filter((path) => path.endsWith("/providers")).length, 1)
    const replace = await action(rows(filtered)[0], "Replace…").run()
    const submit = action(replace, "Replace")
    assert.match(submit.confirm, /Replace.*Héllo.*machine/)
    assert.equal(submit.destructive, true)
    assert.deepEqual(f.writes, [])
  }
})

test("Pi transitions from device authorization to select, masked prompt and verified completion", async () => {
  const f = fixture()
  f.flow.event = {
    type: "device_code",
    verificationUrl: url,
    userCode: "TEST-1234",
    message: "Private"
  }
  const browser = await begin(f)
  pending(browser)
  assert.equal(browser.authUrl, url)
  assert.equal(rows(browser)[0].value, "TEST-1234")
  f.flow.state = "waiting"
  f.flow.prompt = {
    type: "select",
    id: "one",
    message: "Region",
    options: [{ id: "hidden-choice", label: "West", description: "Primary" }]
  }
  delete f.flow.event
  const select = await browser.observe()
  pending(select)
  assert.doesNotMatch(JSON.stringify(select), /hidden-choice/)
  f.reply = () => {
    f.flow.prompt = { id: "two", type: "manual_code", message: "Private", options: [] }
    return structuredClone(f.flow)
  }
  const input = await action(rows(select)[0], "Choose").change()
  pending(input)
  assert.equal(input.fields[0].secret, true)
  f.reply = () => {
    f.provider.credentialType = "oauth"
    return { ...f.flow, state: "complete" }
  }
  const next = action(input, "Continue")
  const result = await next.change({ answer: " fake-input " })
  terminal(result)
  assert.match(result.note, /complete/)
  await assert.rejects(next.change({ answer: "fake-input" }))
  assert.deepEqual(f.writes, [
    ["POST", pi + "/openai/login", { method: "oauth" }, 201],
    ["POST", piFlow + "/answer", { value: "hidden-choice" }, 200],
    ["POST", piFlow + "/answer", { value: "fake-input" }, 200]
  ])
})

test("managed OpenCode replacement sends only visible trimmed answers and the masked API key", async () => {
  const f = fixture("opencode")
  f.provider.credentialType = "oauth"
  const text = { type: "text", key: "tenant", message: "Tenant", options: [] }
  const when = { key: "kind", value: "work", op: "eq" }
  const select = {
    type: "select",
    key: "kind",
    message: "Type",
    defaultValue: "work",
    options: [
      { label: "Office", value: "work", hint: "Organization" },
      { label: "Home", value: "personal" }
    ]
  }
  f.provider.methods.push({
    ...key,
    prompts: [
      select,
      { ...text, when },
      { ...text, key: "skip", when: { ...when, op: "neq" } },
      { ...text, key: "extra", required: false },
      { ...text, key: "region", defaultValue: "private" }
    ]
  })
  const methods = await form(f)
  const options = await action(rows(methods)[1], "Choose").run()
  assert.equal(rows(options)[0].checked, true)
  assert.equal(rows(options)[0].detail, "Organization")
  const page = await action(rows(options)[0], "Choose").run()
  assert.equal(rows(page)[1].value, "Office")
  assert.deepEqual(
    page.fields.map((field) => [field.key, field.secret, field.required]),
    [
      ["input0", true, true],
      ["input1", true, false],
      ["input2", true, false],
      ["apiKey", true, true]
    ]
  )
  assert.doesNotMatch(JSON.stringify(page), /private/i)
  f.reply = () => {
    f.provider.credentialType = "api"
    return { ...f.flow, state: "complete" }
  }
  const result = await action(page, "Replace").change({
    input0: " office ",
    input1: "",
    input2: "",
    apiKey: " fake-input "
  })
  terminal(result)
  assert.match(result.note, /complete/)
  assert.deepEqual(f.writes, [
    [
      "POST",
      providers + "/openai/login",
      {
        methodId: "key",
        inputs: { kind: "work", tenant: "office", region: "private" },
        apiKey: "fake-input"
      },
      201
    ]
  ])
})

test("OpenCode checks the scoped flow without relisting providers while a login holds the profile", async () => {
  const f = fixture("opencode")
  f.flow.state = "waiting"
  f.flow.authorization = { method: "code", url, instructions: "Private" }
  const page = await begin(f)
  pending(page)
  assert.equal(page.authUrl, url)
  assert.equal(page.fields[0].secret, true)
  f.reads.length = 0
  f.reply = () => {
    f.flow.state = "running"
    return structuredClone(f.flow)
  }
  const progress = await action(page, "Continue").change({ answer: "fake-input" })
  pending(progress)
  assert.ok(!f.reads.includes(providers))
  assert.deepEqual(f.writes, [
    ["POST", providers + "/openai/login", { methodId: "0" }, 201],
    ["POST", profileFlow + "/answer", { code: "fake-input" }, 200]
  ])
  f.flow.state = "complete"
  f.provider.credentialType = "oauth"
  const done = await progress.observe()
  terminal(done)
  assert.match(done.note, /complete/)
})

test("settings service hides links, requires confirmation and cancels without any field data", async () => {
  const f = fixture()
  f.flow.event = { type: "auth_url", url, message: "Private" }
  const service = settingsService({ harnesses: harnessProviders }, f)
  const page = await load(service, { ...open, tab: "harnesses" })
  const start = await load(service, click(page, action(rows(page)[0], "Sign In…").id))
  const login = click(start, action(start, "Sign In").id)
  assert.deepEqual(service(line(login)), rejected)
  const browser = await load(service, { ...login, confirmed: true })
  assert.equal(browser.watch_ms, 2000)
  assert.doesNotMatch(JSON.stringify(browser), /https:|synthetic|private/i)
  f.flow.state = "waiting"
  f.flow.prompt = { id: "prompt", type: "secret", message: "Private", options: [] }
  const job = service(line({ watch: browser.token }))
  const input = await finish(service, job.key)
  assert.equal(input.fields[0].secret, true)
  const cancel = action(input, "Cancel Sign-In")
  assert.equal(cancel.auth_cancel, true)
  const request = click(input, cancel.id, { fields: [] })
  assert.deepEqual(service(line(request)), rejected)
  const done = await load(service, { ...request, confirmed: true })
  assert.match(done.note, /cancelled/)
  assert.deepEqual(f.writes[1], ["DELETE", piFlow, undefined, 204])
})

test("sign-out checks the selected provider and verifies removal on both routes", async () => {
  for (const id of ["pi", "opencode"]) {
    for (const changed of [false, true]) {
      const f = fixture(id)
      f.provider.credentialType = "oauth"
      f.reply = () => {
        if (changed) delete f.provider.credentialType
      }
      const page = await harnessProviders(f)
      const logout = action(rows(page)[0], "Sign Out")
      assert.equal(logout.destructive, true)
      const result = await logout.change()
      terminal(result)
      assert.equal(result.note.includes("removed"), changed)
      assert.deepEqual(f.writes, [
        ["DELETE", (id === "pi" ? pi : providers) + "/openai", undefined, 204]
      ])
      await assert.rejects(logout.change())
    }
  }
})

test("no login can use changed server, harness, profile, credential or method data", async () => {
  for (const change of [
    (f) => (f.info.machineId = "other"),
    (f) => (f.server.version = "different"),
    (f) => (f.harness.readiness.path = "other"),
    (f) => (f.profile.harnessId = "pi"),
    (f) => (f.profile.profileKind = "default"),
    (f) => (f.harness.auth = { accounts: [{ ...f.profile, harnessId: "pi" }] }),
    (f) => f.items.push({ ...f.provider, id: "OpenAI" }),
    (f) => (f.provider.credentialType = "oauth"),
    (f) => (f.provider.methods = [key])
  ]) {
    const f = fixture("opencode")
    const page = await form(f)
    change(f)
    const result = await action(page, "Sign In").change()
    terminal(result)
    assert.match(result.note, /Couldn’t/)
    assert.deepEqual(f.writes, [])
  }
})

test("answer and cancellation cannot follow a different provider, profile or flow", async () => {
  for (const wrong of [{ id: "different" }, { providerId: "different" }, { accountId: "other" }]) {
    for (const button of ["Continue", "Cancel Sign-In"]) {
      const f = fixture("opencode")
      f.flow.state = "waiting"
      f.flow.authorization = { url, method: "code", instructions: "" }
      const page = await begin(f)
      Object.assign(f.flow, wrong)
      const result = await action(page, button).change({ answer: "fake-input" })
      terminal(result)
      assert.equal(f.writes.length, 1)
    }
  }
})

test("changed Pi prompts discard previous answers and a lost response never retries the write", async () => {
  const f = fixture()
  f.flow.state = "waiting"
  f.flow.prompt = { type: "text", id: "step1", message: "synthetic-flow", options: [] }
  const first = await begin(f)
  pending(first)
  f.flow.prompt.id = "step2"
  const second = await action(first, "Continue").change({ answer: "fake-input" })
  pending(second)
  assert.equal(f.writes.length, 1)
  f.reply = () => {
    throw new Error("Private")
  }
  const interrupted = await action(second, "Continue").change({ answer: "fake-input" })
  assert.equal(interrupted.authPending, true)
  assert.doesNotMatch(JSON.stringify(interrupted), /private|fake-input|synthetic-flow/i)
  f.flow.state = "error"
  f.flow.error = "Private synthetic-flow https://example.invalid"
  const failed = await action(interrupted, "Check Status").run()
  terminal(failed)
  assert.equal(f.writes.length, 2)
})

test("only official provider login links and explicit device events can leave the reader", async () => {
  for (const unsafe of [
    "http://auth.openai.com/oauth/authorize",
    "https://auth.openai.com.invalid/oauth/authorize",
    "https://auth.openai.com@fake.invalid/oauth/authorize",
    "https://auth.openai.com/other",
    "https://github.com/login/device",
    "https://auth.openai.com:444/oauth/authorize",
    "https://auth.openai.com/oauth/authorize#fragment"
  ]) {
    const f = fixture()
    f.flow.event = { type: "auth_url", url: unsafe, userCode: "TEST-1234" }
    const page = await begin(f)
    pending(page)
    assert.equal(page.authUrl, undefined)
    assert.doesNotMatch(JSON.stringify(page), /TEST-1234/)
  }
})

test("OpenCode cancels only pending attempts and checks credentials on completion races", async () => {
  for (const state of ["running", "complete"]) {
    const f = fixture("opencode")
    f.flow.authorization = { url, method: "auto", instructions: "Private" }
    const page = await begin(f)
    f.flow.state = state
    const result = await action(page, "Cancel Sign-In").change()
    terminal(result)
    if (state === "running") assert.deepEqual(f.writes[1], ["DELETE", profileFlow, undefined, 204])
    else {
      assert.match(result.note, /Couldn’t/)
      assert.equal(f.writes.length, 1)
    }
  }
})

test("Claude Agent can link an existing account without offering implicit account creation", async () => {
  const f = fixture("opencode")
  f.provider.id = "claude-agent"
  f.provider.name = "Claude Agent"
  const options = [{ label: "Sign In", value: "new" }]
  f.provider.methods = [
    {
      ...oauth,
      id: "claude-login",
      prompts: [{ type: "select", key: "account", message: "Account", options }]
    }
  ]
  assert.equal(rows(await harnessProviders(f))[0].title, "No providers found")
  options.push({ label: "Sample", value: "sample-account" })
  const choose = await form(f)
  assert.deepEqual(
    rows(choose).map((item) => item.title),
    ["Sample"]
  )
  const page = await action(rows(choose)[0], "Choose").run()
  f.reply = () => {
    f.provider.credentialType = "oauth"
    return { ...f.flow, providerId: "claude-agent", state: "complete" }
  }
  terminal(await action(page, "Sign In").change())
  assert.deepEqual(f.writes, [
    [
      "POST",
      providers + "/claude-agent/login",
      { methodId: "claude-login", inputs: { account: "sample-account" } },
      201
    ]
  ])
})

test("a disabled capability preserves the existing catalog without any identity probes", async () => {
  const f = fixture()
  f.authAvailable = false
  f.provider.methods = ["api_key"]
  const page = await harnessProviders(f)
  assert.deepEqual(f.reads, [pi])
  assert.deepEqual(rows(page), [{ title: "OpenAI", detail: "Supported methods · API Key" }])
  assert.equal(page.fields, undefined)
})

test("malformed and lost starts never supply a destination or a second login attempt", async () => {
  for (const wrong of [{ id: "../flow" }, { providerId: "other" }, { state: "unknown" }, null]) {
    const f = fixture()
    f.reply = () => {
      if (!wrong) throw new Error("Private fake-input")
      return { ...f.flow, ...wrong, event: { type: "auth_url", url } }
    }
    const submit = action(await form(f), "Sign In")
    const request = submit.change()
    await assert.rejects(submit.change())
    const page = await request
    terminal(page)
    assert.match(page.note, /Couldn’t/)
    await action(page, "Refresh").run()
    assert.equal(f.writes.length, 1)
  }
})
