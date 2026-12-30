import assert from "node:assert/strict"
import { test } from "node:test"

import { accountFixture, action, change, ended, method, rows } from "./settings-account-fixture.mjs"

const account = "harnesses/codex/accounts/local-account"
const login = account + "/login"
const browserUrl = "https://auth.openai.com/oauth/authorize?state=synthetic"
const deviceUrl = "https://auth.openai.com/codex/device"
const browser = { id: "flow-sample", accountId: "local-account", kind: "browser", url: browserUrl }
const device = {
  id: "flow-sample",
  accountId: "local-account",
  kind: "deviceCode",
  userCode: "WXYZ-1234",
  verificationUrl: deviceUrl
}
const complete = { id: "flow-sample", accountId: "local-account", kind: "complete" }

async function begin(f, flow = browser, title = "Browser") {
  f.reply = () => flow
  const choices = await f.choices()
  return change(choices, title)()
}

function pending(page, link) {
  assert.equal(page.authPending, true)
  assert.equal(page.authUrl, link)
  assert.equal(page.back, undefined)
  assert.ok(page.actions.length < 6)
  assert.equal(action(page, "Cancel Sign-In").authCancel, true)
  const cancel = change(page, "Cancel Sign-In")
  const { title, groups, fields, actions, note } = page
  assert.doesNotMatch(
    JSON.stringify({ title, groups, fields, actions, note }),
    /https:|private|flow-sample|local-account/
  )
  return cancel
}

test("browser sign-in checks progress once per page and reflects the verified account", async () => {
  const f = accountFixture()
  const previous = await begin(f)
  const cancel = pending(previous, browserUrl)
  assert.equal(previous.fields, undefined)
  f.reply = () => Object.assign(f.row, { authState: "checking" })
  const current = await previous.observe()
  pending(current, browserUrl)
  await assert.rejects(cancel())
  await assert.rejects(previous.observe())
  f.reply = () => f.signedIn()
  const result = await current.observe()
  ended(result)
  assert.match(result.note, /Signed in/)
  const refreshed = await result.back()
  assert.match(rows(refreshed)[0].detail, /Signed in/)
  assert.deepEqual(f.writes, [
    ["POST", login, { methodId: "chatgpt" }, 201],
    ["POST", account + "/auth/probe", {}, 200],
    ["POST", account + "/auth/probe", {}, 200]
  ])
  assert.equal(f.refreshes, 3)
})

test("device code is for copying only on the pending page and cancel never removes the account", async () => {
  const f = accountFixture()
  const page = await begin(f, device, "Device Code")
  const cancel = pending(page, deviceUrl)
  assert.equal(rows(page).filter((row) => row.value === device.userCode).length, 1)
  assert.equal(page.fields, undefined)
  assert.equal(typeof page.observe, "function")
  f.reply = () => undefined
  const result = await cancel()
  ended(result)
  assert.match(result.note, /cancel/i)
  await assert.rejects(page.observe())
  await assert.rejects(cancel())
  assert.deepEqual(f.writes, [
    ["POST", login, { methodId: "chatgptDeviceCode" }, 201],
    ["DELETE", login + "/flow-sample", undefined, 204]
  ])
})

test("API key stays in one confirmed login and never reappears on the result", async () => {
  const f = accountFixture()
  const key = await action(await f.choices(), "API Key…").run()
  assert.deepEqual(f.writes, [])
  assert.deepEqual(key.fields, [{ key: "apiKey", title: "API Key", secret: true, required: true }])
  assert.equal(key.observe, undefined)
  f.reply = () => {
    Object.assign(f.signedIn(), { label: "sample-input", authMethod: "apiKey", detail: "private" })
    return complete
  }
  const submit = change(key, "Sign In")
  const result = await submit({ apiKey: "  sample-input  " })
  ended(result)
  assert.match(result.note, /Signed in/)
  await assert.rejects(submit({ apiKey: "second-input" }))
  assert.deepEqual(f.writes, [["POST", login, { methodId: "apiKey", apiKey: "sample-input" }, 201]])
})

test("Claude and Google use the advertised browser method and a separately confirmed secret answer", async () => {
  for (const [id, title, methodId, link] of [
    [
      "claude-code",
      "Claude Code",
      "claude-login",
      "https://claude.ai/oauth/authorize?state=sample"
    ],
    [
      "antigravity",
      "Antigravity",
      "google",
      "https://accounts.google.com/o/oauth2/auth?client_id=sample"
    ]
  ]) {
    const f = accountFixture(id, title)
    f.methods = [method(methodId, "browser")]
    const page = await begin(f, { ...browser, kind: "pasteCode", url: link })
    const cancel = pending(page, link)
    assert.deepEqual(page.fields, [{ key: "code", title: "Code", required: true, secret: true }])
    assert.equal(page.observe, undefined)
    f.reply = () => {
      f.signedIn()
      return complete
    }
    const result = await change(page, "Continue")({ code: " sample-input#example " })
    ended(result)
    assert.match(result.note, /Signed in/)
    await assert.rejects(cancel())
    const path = "harnesses/" + id + "/accounts/local-account/login"
    assert.deepEqual(f.writes, [
      ["POST", path, { methodId }, 201],
      ["POST", path + "/flow-sample/answer", { code: "sample-input#example" }, 200]
    ])
  }
})

test("cancelling a pasted code request discards fields and invalidates its answer", async () => {
  const f = accountFixture("claude-code", "Claude Code")
  f.methods = [method("claude-login", "browser")]
  const page = await begin(f, {
    ...browser,
    kind: "pasteCode",
    url: "https://claude.ai/oauth/authorize"
  })
  f.reply = () => undefined
  const result = await change(page, "Cancel Sign-In")({ code: "sample-input" })
  ended(result)
  assert.equal(f.writes.length, 2)
  assert.deepEqual(f.writes[1], [
    "DELETE",
    "harnesses/claude-code/accounts/local-account/login/flow-sample",
    undefined,
    204
  ])
  await assert.rejects(change(page, "Continue")({ code: "sample-input" }))
})

test("untrusted links never enable opening, collecting a code or probing", async () => {
  for (const url of [
    "http://auth.openai.com/oauth/authorize",
    "https://auth.openai.com.example.invalid/oauth/authorize",
    "https://auth.openai.com@other.invalid/oauth/authorize",
    "https://sample@auth.openai.com/oauth/authorize",
    "https://auth.openai.com:8443/oauth/authorize",
    "https://auth.openai.com/other/../oauth/authorize",
    "https://auth.openai.com/redirect?url=https://example.invalid",
    "https://auth.openai.com/codex/device",
    "https://claude.ai/oauth/authorize",
    browserUrl + "&access_token=private",
    browserUrl + "&client_secret=private",
    browserUrl + "\nprivate",
    browserUrl + "#access_token=private",
    "https://127.0.0.1/oauth/authorize",
    "file:///private"
  ]) {
    const f = accountFixture()
    const page = await begin(f, { ...browser, url })
    const cancel = pending(page, undefined)
    assert.equal(page.fields, undefined)
    assert.equal(page.observe, undefined)
    assert.equal(page.actions.length, 1)
    f.reply = () => undefined
    ended(await cancel())
    assert.equal(f.writes.length, 2)
  }
})

test("unexpected device data is never reflected as a code or link", async () => {
  for (const userCode of [
    "",
    "WXYZ\nprivate",
    "https://sample.invalid",
    "SK-EXAMPLE",
    "FLOW-SAMPLE",
    "LOCAL-ACCOUNT",
    "A".repeat(100)
  ]) {
    const f = accountFixture()
    const page = await begin(f, { ...device, userCode }, "Device Code")
    pending(page, undefined)
    assert.equal(page.groups, undefined)
    assert.equal(page.observe, undefined)
    assert.equal(f.writes.length, 1)
  }
})

test("malformed pasted input leaves the same flow cancellable and the new field empty", async () => {
  const f = accountFixture("claude-code", "Claude Code")
  f.methods = [method("claude-login", "browser")]
  const url = "https://claude.ai/oauth/authorize"
  const page = await begin(f, { ...browser, kind: "pasteCode", url })
  const answer = change(page, "Continue")
  const next = await answer({ code: "sample-input\nother" })
  const cancel = pending(next, url)
  assert.equal(next.fields[0].value, undefined)
  assert.doesNotMatch(JSON.stringify(next), /sample-input/)
  await assert.rejects(answer({ code: "sample-input" }))
  assert.equal(f.writes.length, 1)
  f.reply = () => undefined
  ended(await cancel())
  assert.equal(f.writes[1][0], "DELETE")
})

test("a flow must match the account and selected method before offering further actions", async () => {
  for (const patch of [
    { id: "../other" },
    { id: "" },
    { accountId: "LOCAL-ACCOUNT" },
    { accountId: "shared-elsewhere" },
    { accountId: "someone-else" },
    { kind: "pasteCode" },
    { kind: "terminal", terminalKey: "private" },
    device,
    complete
  ]) {
    const f = accountFixture()
    const result = await begin(f, { ...browser, ...patch })
    ended(result)
    assert.match(result.note, /verify/)
    assert.equal(f.writes.length, 1)
  }
})

test("stale method selection, ownership, and membership block credential submission", async () => {
  for (const invalidate of [
    (f) => {
      f.current.machineId = "other-mac"
    },
    (f) => {
      f.harness.readiness.path = "/other"
    },
    (f) => {
      f.methods.pop()
    },
    (f) => {
      f.harness.auth = { supportsMultipleAccounts: true, accounts: f.rows }
    },
    (f) => {
      f.row.canLogin = false
    },
    (f) => {
      f.row.profileKind = "default"
    },
    (f) => {
      f.row.email = "other@example.invalid"
    },
    (f) => {
      f.harness.auth = { supportsMultipleAccounts: true, loginMethods: f.methods, accounts: [] }
    },
    (f) => {
      f.harness.auth = {
        supportsMultipleAccounts: true,
        loginMethods: f.methods,
        accounts: [{ ...f.row, canLogin: false }]
      }
    },
    (f) => {
      f.others = [{ id: "cursor", auth: { accounts: [{ ...f.row, harnessId: "cursor" }] } }]
    }
  ]) {
    const f = accountFixture()
    const key = await action(await f.choices(), "API Key…").run()
    invalidate(f)
    const result = await change(key, "Sign In")({ apiKey: "sample-input" })
    ended(result)
    assert.match(result.note, /verify/)
    assert.deepEqual(f.writes, [])
  }
})

test("a changed machine, account or capability stops pending probes and cancellation before dispatch", async () => {
  for (const invalidate of [
    (f) => {
      f.authAvailable = false
    },
    (f) => {
      f.info.kind = "remote"
    },
    (f) => {
      f.current.version = "2"
    },
    (f) => {
      f.row.canLogin = false
    },
    (f) => {
      f.row.id = "different"
    },
    (f) => {
      f.row.profileKind = "default"
    },
    (f) => {
      f.row.label = "Other"
    },
    (f) => {
      f.row.authState = "error"
    },
    (f) => {
      f.methods.shift()
    },
    (f) => {
      f.harness.auth = { supportsMultipleAccounts: true }
    },
    (f) => {
      f.harness.auth = { supportsMultipleAccounts: true, loginMethods: f.methods }
    },
    (f) => {
      f.harness.auth = { supportsMultipleAccounts: true, accounts: f.rows }
    },
    (f) => {
      f.rows = []
    }
  ]) {
    for (const cancel of [false, true]) {
      const f = accountFixture()
      const page = await begin(f)
      const next = cancel ? change(page, "Cancel Sign-In") : page.observe
      invalidate(f)
      const result = await next()
      ended(result)
      assert.match(
        result.note,
        cancel ? /Couldn’t confirm cancellation/ : /Couldn’t verify sign-in/
      )
      assert.equal(f.writes.length, 1)
    }
  }
})

test("an already completed browser sign-in suppresses stale cancel and probe requests", async () => {
  for (const cancel of [false, true]) {
    const f = accountFixture()
    const page = await begin(f)
    const next = cancel ? change(page, "Cancel Sign-In") : page.observe
    f.signedIn()
    const result = await next()
    ended(result)
    assert.match(result.note, /Signed in/)
    assert.equal(f.writes.length, 1)
  }
})

test("a missing, mismatched or failed probe stops observation without echoing details or resending", async () => {
  for (const mode of ["lost", "wrong", "conflict", "error", "expired", "unavailable"]) {
    const f = accountFixture()
    const page = await begin(f)
    f.reply = () => {
      if (mode === "lost") throw new Error("private https://example.invalid/flow-sample")
      if (mode === "wrong") return { ...f.signedIn(), id: "other" }
      if (mode === "conflict") return { ...f.row, authState: "authenticated" }
      return Object.assign(f.row, { authState: mode, detail: "private" })
    }
    const result = await page.observe()
    ended(result)
    assert.match(result.note, /verify/)
    await assert.rejects(page.observe())
    assert.equal(f.writes.length, 2)
  }
})

test("the answer must complete the same flow and account with a verified roster change", async () => {
  for (const mode of ["lost", "wrong flow", "wrong account", "not complete", "no change"]) {
    const f = accountFixture("claude-code", "Claude Code")
    f.methods = [method("claude-login", "browser")]
    const page = await begin(f, {
      ...browser,
      kind: "pasteCode",
      url: "https://claude.ai/oauth/authorize"
    })
    f.reply = () => {
      if (mode === "no change") return complete
      f.signedIn()
      if (mode === "lost") throw new Error("sample-input")
      if (mode === "wrong account") return { ...complete, accountId: "other" }
      if (mode === "wrong flow") return { ...complete, id: "wrong" }
      return { ...complete, kind: "pasteCode" }
    }
    const answer = change(page, "Continue")
    const result = await answer({ code: "sample-input" })
    ended(result)
    assert.match(result.note, /verify/)
    await assert.rejects(answer({ code: "other" }))
    assert.equal(f.writes.length, 2)
  }
})

test("only one transition can take a pending step while a probe is outstanding", async () => {
  const f = accountFixture()
  const page = await begin(f)
  const waiting = Promise.withResolvers()
  const started = Promise.withResolvers()
  f.reply = () => {
    started.resolve()
    return waiting.promise
  }
  const next = page.observe()
  await started.promise
  await assert.rejects(page.observe())
  await assert.rejects(change(page, "Cancel Sign-In")())
  waiting.resolve(f.signedIn())
  ended(await next)
  assert.equal(f.writes.length, 2)
})

test("the original time limit survives progress and expires without another probe", async (t) => {
  let now = 0
  t.mock.method(performance, "now", () => now)
  const f = accountFixture()
  const page = await begin(f, device, "Device Code")
  f.reply = () => f.row
  now = 10 * 60 * 1000 - 1
  const current = await page.observe()
  pending(current, deviceUrl)
  assert.equal(page.authUrl, undefined)
  assert.doesNotMatch(JSON.stringify(page), /WXYZ/)
  now++
  const result = await current.observe()
  ended(result)
  assert.match(result.note, /timed out/)
  assert.equal(current.authUrl, undefined)
  assert.doesNotMatch(JSON.stringify(current), /WXYZ/)
  assert.equal(f.writes.length, 2)
})

test("the server can select the account during sign-in without another activation write", async () => {
  const f = accountFixture()
  f.row.isActive = false
  const sibling = { ...f.row, id: "original", authState: "authenticated", isActive: true }
  f.rows.push(sibling)
  const page = await begin(f)
  f.reply = () => {
    sibling.isActive = false
    return Object.assign(f.signedIn(), { isActive: true, email: "me@example.invalid" })
  }
  const result = await page.observe()
  assert.match(result.note, /Signed in/)
  assert.equal(f.writes.length, 2)
  const list = await action(result, "View Accounts").run()
  assert.deepEqual(
    rows(list).map((row) => row.value),
    ["Active", "Inactive"]
  )
  await assert.rejects(result.back())
})

test("lost login and cancellation replies never retry or report success", async () => {
  for (const cancel of [false, true]) {
    const f = accountFixture()
    let perform
    if (cancel) perform = change(await begin(f), "Cancel Sign-In")
    else perform = change(await f.choices(), "Browser")
    f.reply = () => {
      throw new Error("private mock error")
    }
    const result = await perform()
    ended(result)
    assert.match(result.note, /Couldn’t/)
    await assert.rejects(perform())
    assert.equal(f.writes.length, cancel ? 2 : 1)
  }
})
