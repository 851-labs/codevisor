import assert from "node:assert/strict"
import { test } from "node:test"

import { accountFixture, action, change, method, rows } from "./settings-account-fixture.mjs"
import { harnessAccounts } from "./settings-harness-accounts.mjs"
import { click, line, load, open, rejected } from "./settings-service-fixture.mjs"
import { settingsService } from "./settings-service.mjs"

const base = "harnesses/codex/accounts"
const path = base + "/local-account"
const harnesses = { ...open, tab: "harnesses" }

function titles(page) {
  return page.actions.map(({ title }) => title)
}

function another(f, patch = {}) {
  return { ...f.row, id: "new-account", label: "Work", isActive: false, ...patch }
}

function legacy() {
  const f = accountFixture()
  f.authAvailable = true
  f.harness.enabled = true
  f.harness.readiness.version = "1.2.3"
  f.harness.settings = { global: { installed: true, enabled: true } }
  f.harness.auth = { supportsMultipleAccounts: true }
  delete f.harness.launchKind
  Object.assign(f.row, {
    id: "main-profile",
    profileKind: "default",
    label: "Home",
    authState: "authenticated"
  })
  f.rows.push(another(f, { id: "work-profile", profileKind: "managed" }))
  return f
}

test("legacy discovery retains confirmed switching with authAvailable enabled", async () => {
  const f = legacy()
  const service = settingsService({ harnesses: harnessAccounts }, f)
  const list = await load(service, harnesses)
  assert.deepEqual(titles(list), ["Refresh"])
  assert.deepEqual(rows(list).map(titles), [[], ["Use"]])
  const use = action(rows(list)[1], "Use")
  assert.match(use.confirm, /Use .*Work/)
  assert.deepEqual(service(line(click(list, use.id))), rejected)
  assert.deepEqual(f.writes, [])
  f.reply = () => {
    f.rows[0].isActive = false
    f.rows[1].isActive = true
    return f.rows
  }
  const confirmed = click(list, use.id, { confirmed: true })
  const selected = await load(service, confirmed)
  assert.equal(rows(selected)[1].value, "Active")
  assert.deepEqual(rows(selected).map(titles), [["Use"], []])
  assert.doesNotMatch(JSON.stringify(selected), /work-profile|main-profile|synthetic/)
  assert.deepEqual(service(line(confirmed)), rejected)
  assert.deepEqual(f.writes, [["POST", base + "/work-profile/activate", {}, 200]])
})

test("a legacy account switch still rechecks the harness version before writing", async () => {
  const f = legacy()
  const use = change(rows(await f.open())[1], "Use")
  f.harness.readiness.version = "1.2.4"
  await assert.rejects(use(), /Couldn’t confirm/)
  assert.deepEqual(f.writes, [])
})

test("missing or incomplete discovery keeps the old controls and hides all new writes", async () => {
  for (const mode of [
    "both absent",
    "no accounts",
    "no methods",
    "empty methods",
    "malformed methods",
    "wrong selection",
    "partial",
    "conflicting"
  ]) {
    const f = legacy()
    f.rows[1].canLogout = true
    f.rows.push(another(f, { profileKind: "managed", authState: "unauthenticated" }))
    const auth = f.harness.auth
    if (!["both absent", "no accounts"].includes(mode)) auth.accounts = structuredClone(f.rows)
    if (!["both absent", "no methods"].includes(mode)) auth.loginMethods = f.methods
    if (mode === "empty methods") auth.loginMethods = []
    if (mode === "malformed methods") auth.loginMethods = [null]
    if (mode === "wrong selection") auth.activeAccountId = "work-profile"
    if (mode === "partial") auth.accounts.pop()
    if (mode === "conflicting") auth.accounts[1].canLogout = false
    const list = await f.open()
    assert.deepEqual(titles(list), ["Refresh"], mode)
    assert.deepEqual(rows(list).map(titles), [[], ["Use"], []], mode)
    assert.deepEqual(f.writes, [])
  }
})

test("a downgrade to a legacy report revokes open managed-account writes", async () => {
  for (const title of ["Add Account", "Sign Out", "Remove Account"]) {
    const f = accountFixture()
    f.signedIn()
    const list = await f.open()
    const perform = change(title === "Add Account" ? list : rows(list)[0], title)
    f.harness.auth = { supportsMultipleAccounts: true }
    await assert.rejects(perform(), /Couldn’t confirm/)
    assert.deepEqual(f.writes, [])
  }
})

test("a legacy report ends a pending code entry without submitting it or retaining sign-in", async () => {
  const f = accountFixture("claude-code", "Claude Code")
  f.methods = [method("claude-login", "browser")]
  f.rows.push(another(f, { authState: "authenticated", canLogout: true }))
  const service = settingsService({ harnesses: harnessAccounts }, f)
  const list = await load(service, harnesses)
  const choices = await load(service, click(list, action(rows(list)[0], "Sign In…").id))
  f.reply = () => ({
    id: "flow-sample",
    kind: "pasteCode",
    accountId: f.row.id,
    url: "https://claude.ai/oauth/authorize"
  })
  const step = await load(
    service,
    click(choices, action(choices, "Browser").id, { confirmed: true })
  )
  f.harness.auth = { supportsMultipleAccounts: true }
  const submit = click(step, action(step, "Continue").id, {
    confirmed: true,
    fields: [{ key: "code", value: "sample-input" }]
  })
  const result = await load(service, submit)
  assert.match(result.note, /verify/)
  assert.equal(result.auth_pending, undefined)
  assert.doesNotMatch(JSON.stringify(result), /sample-input|https:|flow-sample/)
  assert.deepEqual(service(line(submit)), rejected)
  const fresh = await load(service, harnesses)
  assert.deepEqual(titles(fresh), ["Refresh"])
  assert.deepEqual(rows(fresh).map(titles), [[], ["Use"]])
  assert.equal(f.writes.length, 1)
})

test("unavailable sign-in leaves existing account actions and provider entry points alone", async () => {
  for (const enabled of [false, undefined, 1, "true"]) {
    const f = accountFixture()
    f.authAvailable = enabled
    f.signedIn()
    f.rows.push(another(f), another(f, { id: "inactive", authState: "expired" }))
    const list = await f.open()
    assert.deepEqual(titles(list), ["Refresh"])
    assert.deepEqual(rows(list).map(titles), [[], ["Use"], []])
  }
  const pi = accountFixture("pi", "Pi")
  assert.deepEqual(titles(rows(await pi.open())[0]), [])
  const profile = accountFixture("opencode", "OpenCode")
  profile.providers = ({ accountId }) => ({ title: accountId })
  const list = await profile.open()
  assert.deepEqual(titles(list), ["Refresh", "New Profile…"])
  const [row] = rows(list)
  assert.deepEqual(titles(row), ["Providers", "Rename…", "Remove"])
  assert.equal((await action(row, "Providers").run()).title, "local-account")
  assert.deepEqual(profile.writes, [])
})

test("new actions exclude shared and default profiles and respect login and logout capabilities", async () => {
  const f = accountFixture()
  f.rows.push(
    another(f, { id: "ShArEd-sample", authState: "expired" }),
    another(f, { id: "shared-other", authState: "authenticated", canLogout: true }),
    another(f, {
      id: "external",
      profileKind: "default",
      authState: "authenticated",
      canLogout: true
    }),
    another(f, { id: "no-login", canLogin: false }),
    another(f, { id: "no-logout", authState: "authenticated" }),
    another(f, { id: "waiting", authState: "checking" }),
    another(f, { id: "ready", authState: "authenticated", canLogout: true })
  )
  const list = await f.open()
  assert.deepEqual(rows(list).map(titles), [
    ["Sign In…", "Remove Account"],
    [],
    ["Use"],
    ["Use"],
    ["Remove Account"],
    ["Use", "Remove Account"],
    ["Remove Account"],
    ["Use", "Sign Out", "Remove Account"]
  ])
  f.multiple = false
  const single = await f.open()
  assert.deepEqual(titles(single), ["Refresh"])
  assert.deepEqual(titles(rows(single)[0]), ["Sign In…"])
  assert.deepEqual(titles(rows(single).at(-1)), ["Sign Out"])
  assert.deepEqual(f.writes, [])
})

test("only unambiguous advertised methods can be used, without reflecting server text", async () => {
  const f = accountFixture()
  f.methods = [
    method("chatgpt", "browser"),
    method("ChatGPT", "browser"),
    method("chatgptDeviceCode", "browser"),
    method("shell", "terminal"),
    method("sample", "agent"),
    method("other", "apiKey")
  ]
  const unavailable = await f.open()
  assert.deepEqual(titles(rows(unavailable)[0]), ["Remove Account"])
  assert.deepEqual(titles(unavailable), ["Refresh"])
  f.methods.push({
    ...method("apiKey", "apiKey"),
    name: "private",
    description: "https://example.invalid"
  })
  const page = await f.choices()
  assert.deepEqual(titles(page), ["API Key…"])
  assert.doesNotMatch(JSON.stringify(page), /private|https:/)
  f.methods.pop()
  await assert.rejects(action(page, "API Key…").run())
  assert.deepEqual(f.writes, [])
})

test("add and login require distinct confirmations for a verified new account", async () => {
  const f = accountFixture()
  f.rows = []
  const service = settingsService({ harnesses: harnessAccounts }, f)
  const list = await load(service, harnesses)
  const add = action(list, "Add Account")
  assert.match(add.confirm, /Codex/)
  assert.deepEqual(service(line(click(list, add.id))), rejected)
  assert.deepEqual(f.writes, [])
  f.reply = () => {
    f.rows.push(f.row)
    return f.row
  }
  const choices = await load(service, click(list, add.id, { confirmed: true }))
  assert.equal(rows(choices)[0].title, "Personal")
  const browser = action(choices, "Browser")
  assert.deepEqual(service(line(click(choices, browser.id))), rejected)
  assert.deepEqual(f.writes, [["POST", base, {}, 201]])
  f.reply = () => {
    f.signedIn()
    return { id: "flow-sample", accountId: f.row.id, kind: "complete" }
  }
  const result = await load(service, click(choices, browser.id, { confirmed: true }))
  assert.match(result.note, /Signed in/)
  assert.deepEqual(f.writes, [
    ["POST", base, {}, 201],
    ["POST", path + "/login", { methodId: "chatgpt" }, 201]
  ])
})

test("unverified creation cannot start login, activate or remove an account", async () => {
  for (const mode of [
    "shared",
    "default",
    "different",
    "duplicate",
    "missing",
    "signed in",
    "lost"
  ]) {
    const f = accountFixture()
    const add = change(await f.open(), "Add Account")
    f.reply = () => {
      const row = another(f)
      if (mode === "shared") row.id = "shared-example"
      if (mode === "default") row.profileKind = "default"
      if (mode === "signed in") row.authState = "authenticated"
      if (mode === "duplicate") return f.row
      if (mode !== "missing") f.rows.push(row)
      if (mode === "lost") throw new Error("private")
      if (mode === "different") return { ...row, id: "wrong" }
      return row
    }
    await assert.rejects(add(), /Couldn’t confirm/)
    await assert.rejects(add())
    assert.deepEqual(f.writes, [["POST", base, {}, 201]])
  }
})

test("Settings resumes the same pending paste step, keeping the link private and skipping fields on cancel", async () => {
  const f = accountFixture("claude-code", "Claude Code")
  f.methods = [method("claude-login", "browser")]
  const service = settingsService(
    { harnesses: harnessAccounts, skills: () => ({ title: "Skills" }) },
    f
  )
  const list = await load(service, harnesses)
  const choices = await load(service, click(list, action(rows(list)[0], "Sign In…").id))
  f.reply = () => ({
    id: "flow-sample",
    kind: "pasteCode",
    accountId: f.row.id,
    url: "https://claude.ai/oauth/authorize?state=private"
  })
  const step = await load(
    service,
    click(choices, action(choices, "Browser").id, { confirmed: true })
  )
  assert.equal(step.fields[0].secret, true)
  assert.equal(step.fields[0].value, "")
  assert.equal(step.watch_ms, undefined)
  assert.equal(step.back, false)
  assert.equal(step.actions.find((button) => button.auth_host)?.auth_host, "claude.ai")
  assert.doesNotMatch(JSON.stringify(step), /https:|local-account|flow-sample|private/)
  await load(service, open)
  const resumed = await load(service, harnesses)
  assert.notEqual(step.token, resumed.token)
  assert.deepEqual(resumed.actions, step.actions)
  const cancel = action(resumed, "Cancel Sign-In")
  assert.ok(cancel.auth_cancel)
  assert.deepEqual(service(line(click(step, cancel.id, { confirmed: true, fields: [] }))), rejected)
  assert.deepEqual(service(line(click(resumed, cancel.id, { fields: [] }))), rejected)
  assert.equal(f.writes.length, 1)
  f.reply = () => undefined
  const result = await load(service, click(resumed, cancel.id, { confirmed: true, fields: [] }))
  assert.match(result.note, /cancel/i)
  assert.equal(f.writes.length, 2)
  assert.deepEqual(f.writes[1], [
    "DELETE",
    "harnesses/claude-code/accounts/local-account/login/flow-sample",
    undefined,
    204
  ])
  assert.deepEqual((await load(service, harnesses)).groups, list.groups)
})

test("a Settings watch can only probe the pending account and no longer runs after success", async () => {
  const f = accountFixture()
  const service = settingsService({ harnesses: harnessAccounts }, f)
  const list = await load(service, harnesses)
  const choices = await load(service, click(list, action(rows(list)[0], "Sign In…").id))
  f.reply = () => ({
    id: "flow-sample",
    kind: "deviceCode",
    accountId: f.row.id,
    verificationUrl: "https://auth.openai.com/codex/device",
    userCode: "WXYZ-1234"
  })
  const page = await load(
    service,
    click(choices, action(choices, "Device Code").id, { confirmed: true })
  )
  assert.equal(page.watch_ms, 2000)
  assert.equal(page.auth_pending, true)
  assert.equal(rows(page)[0].device_code, true)
  assert.equal(rows(page)[0].value, "WXYZ-1234")
  f.reply = () => f.signedIn()
  const result = await load(service, { watch: page.token })
  assert.match(result.note, /Signed in/)
  assert.equal(result.watch_ms, undefined)
  assert.equal(result.auth_pending, undefined)
  assert.doesNotMatch(JSON.stringify(result), /WXYZ|https:|flow-sample/)
  assert.deepEqual(service(line({ watch: page.token })), rejected)
  assert.deepEqual(service(line({ watch: result.token })), rejected)
  assert.deepEqual(f.writes, [
    ["POST", path + "/login", { methodId: "chatgptDeviceCode" }, 201],
    ["POST", path + "/auth/probe", {}, 200]
  ])
})

test("sign-out and removal verify the selected managed account and preserve siblings", async () => {
  const f = accountFixture()
  f.signedIn()
  f.rows.push(another(f))
  const [row] = rows(await f.open())
  assert.match(action(row, "Sign Out").confirm, /Personal/)
  f.reply = () => Object.assign(f.row, { authState: "unauthenticated", canLogout: false })
  const list = await change(row, "Sign Out")()
  assert.match(rows(list)[0].detail, /Not signed in/)
  await assert.rejects(change(row, "Remove Account")())
  const current = rows(list)[0]
  const remove = action(current, "Remove Account")
  assert.ok(remove.destructive)
  assert.match(remove.confirm, /Personal.*active selection/)
  f.reply = () => {
    f.rows.shift()
  }
  const saved = await change(current, "Remove Account")()
  assert.deepEqual(
    rows(saved).map((entry) => entry.title),
    ["Work"]
  )
  assert.deepEqual(f.writes, [
    ["POST", path + "/logout", {}, 200],
    ["DELETE", path, undefined, 204]
  ])
})

test("destructive changes reject lost or conflicting receipts and readback without retrying", async () => {
  for (const mode of [
    "wrong account",
    "still signed in",
    "lost",
    "still present",
    "unexpected body"
  ]) {
    const f = accountFixture()
    f.signedIn()
    const remove = mode === "still present" || mode === "unexpected body"
    const button = change(rows(await f.open())[0], remove ? "Remove Account" : "Sign Out")
    f.reply = () => {
      if (mode === "still present") return undefined
      if (mode === "unexpected body") return f.rows.pop()
      if (mode === "lost") throw new Error("private")
      if (mode === "wrong account") {
        Object.assign(f.row, { authState: "unauthenticated", canLogout: false })
        return another(f)
      }
      return { ...f.row, authState: "unauthenticated", canLogout: false }
    }
    await assert.rejects(button(), /Couldn’t confirm/)
    await assert.rejects(button())
    assert.equal(f.writes.length, 1)
  }
})

test("managed Cursor, Grok and Muse accounts use their advertised method and provider link", async () => {
  for (const [id, title, methodId, url] of [
    ["cursor", "Cursor", "cursor-login", "https://cursor.com/loginDeepControl?mode=login"],
    ["grok-build", "Grok Build", "grok.com", "https://auth.x.ai/device?user_code=WXYZ-1234"],
    ["muse-code", "Muse Code", "deviceCode", "https://meta.ai/device"]
  ]) {
    const f = accountFixture(id, title)
    const browser = id === "cursor"
    const kind = browser ? "browser" : "deviceCode"
    f.methods = [method(methodId, kind)]
    const step = { id: "flow-sample", kind, accountId: f.row.id }
    if (browser) step.url = url
    else Object.assign(step, { verificationUrl: url, userCode: "WXYZ-1234" })
    f.reply = () => step
    const page = await change(await f.choices(), browser ? "Browser" : "Device Code")()
    assert.equal(page.authUrl, url)
    assert.equal(typeof page.observe, "function")
    assert.deepEqual(f.writes, [
      ["POST", "harnesses/" + id + "/accounts/local-account/login", { methodId }, 201]
    ])
    f.reply = () => undefined
    const result = await change(page, "Cancel Sign-In")()
    assert.match(result.note, /cancelled/)
  }
})

test("API key input never submits blank, malformed, multiline or oversized values", async () => {
  const f = accountFixture()
  for (const apiKey of [undefined, 1, " ", "fake\0key", "fake\nkey", "X".repeat(4097)]) {
    const editor = await action(await f.choices(), "API Key…").run()
    const result = await change(editor, "Sign In")({ apiKey })
    assert.match(result.note, /valid API key/)
    assert.doesNotMatch(JSON.stringify(result), /fake|XXXX/)
  }
  assert.deepEqual(f.writes, [])
})
