import assert from "node:assert/strict"
import { test } from "node:test"

import { personalAccount } from "./cloud-email.mjs"
import { click, expectFailure, line, load, open, rejected } from "./settings-service-fixture.mjs"
import { settingsService } from "./settings-service.mjs"

const start = { ...open, tab: "account" }
const email = "person@example.com"
const input = " Person@EXAMPLE.com "
const password = " synthetic-pass "
const code = "012345"
const signedOut = { user: null }
const signedIn = {
  user: { id: "private-id", name: "Person", email },
  providers: ["credential", "github", "apple"]
}
const sent = { ok: true }
const unverified = { reason: "emailNotVerified" }
const failure = new Error("private-error")
const back = () => ({ title: "Parent" })

function fixture(...results) {
  const calls = []
  async function request(op, fields = {}) {
    calls.push([op, fields])
    const result = results.shift()
    if (result instanceof Error) throw result
    return result
  }

  const service = settingsService(
    { account: () => personalAccount(request, back) },
    { secureFields: true, write() {} }
  )

  async function visit(command) {
    const page = await load(service, command)
    assert.equal(page.tab, "account")
    assert.doesNotMatch(JSON.stringify(page), /private-|synthetic-pass|012345/)
    for (const field of page.fields) {
      assert.equal(field.required, true)
      if (field.key === "email") {
        assert.equal(field.secret, undefined)
      } else {
        assert.equal(field.secret, true)
        assert.equal(field.value, "")
      }
    }
    return page
  }

  return {
    calls,
    service,
    open: () => visit(start),
    back: (page) => visit(click(page, 0)),
    press: (page, title, values = {}) => visit(submit(page, title, values))
  }
}

function submit(page, title, values) {
  const action = page.actions.find((item) => item.title === title)
  assert.ok(action, `Missing ${title} on ${page.title}`)
  const fields = page.fields.map(({ key, value }) => ({ key, value: values[key] ?? value }))
  return click(page, action.id, { fields, confirmed: !!action.confirm })
}

test("login accepts an existing short password and shows only the authorized identity and linked providers", async () => {
  const flow = fixture(signedOut, {
    ...signedIn,
    token: "private-token",
    providers: ["credential", "private-provider", "apple", "github", "apple"]
  })
  const login = await flow.open()
  const account = await flow.press(login, "Sign In", { email: input, password: " x " })
  assert.deepEqual(flow.calls, [
    ["status", {}],
    ["signIn", { email, password: " x " }]
  ])
  assert.deepEqual(account.fields, [])
  const [identity, connected] = account.groups
  assert.equal(identity.rows[0].title, "Person")
  assert.equal(identity.rows[0].detail, email)
  assert.deepEqual(
    connected.rows.map((row) => row.title),
    ["GitHub", "Apple", "Email and Password"]
  )
  assert.equal((await flow.back(account)).title, "Parent")
  assert.equal(flow.calls.length, 2)
})

test("restored sessions require explicit sign-out confirmation and cannot replay it", async () => {
  const flow = fixture(signedIn, signedOut)
  const account = await flow.open()
  const signOut = submit(account, "Sign Out", {})
  assert.equal(signOut.confirmed, true)
  assert.deepEqual(flow.service(line({ ...signOut, confirmed: false })), rejected)
  assert.deepEqual(flow.calls, [["status", {}]])
  const login = await flow.press(account, "Sign Out")
  assert.equal(login.title, "Sign In")
  assert.equal(login.fields[0].value, "")
  assert.deepEqual(flow.service(line(signOut)), rejected)
  assert.deepEqual(flow.calls, [
    ["status", {}],
    ["signOut", { userId: "private-id" }]
  ])
})

test("unavailable status and uncertain sign-out only retry status", async () => {
  const flow = fixture(
    failure,
    { user: { id: "" } },
    { user: { id: "private-id" } },
    failure,
    signedOut
  )
  const unavailable = await flow.open()
  assert.equal(unavailable.fields.length, 0)
  const invalid = await flow.press(unavailable, "Try Again")
  const account = await flow.press(invalid, "Try Again")
  assert.match(account.groups[1].note, /Couldn’t load/)
  const unknown = await flow.press(account, "Sign Out")
  assert.match(unknown.note, /confirm sign-out/)
  assert.equal((await flow.press(unknown, "Try Again")).title, "Sign In")
  assert.deepEqual(
    flow.calls.map(([op]) => op),
    ["status", "status", "status", "signOut", "status"]
  )
})

test("signup waits for verification and retries a failed code without credentials on the page", async () => {
  const flow = fixture(signedOut, sent, failure, signedIn)
  const signup = await flow.press(await flow.open(), "Create Account", { email: input })
  const verify = await flow.press(signup, "Create", { password })
  assert.equal(verify.title, "Verify Email")
  assert.deepEqual(
    verify.fields.map(({ key }) => key),
    ["code"]
  )
  const retry = await flow.press(verify, "Verify", { code })
  assert.match(retry.note, /try again/i)
  const account = await flow.press(retry, "Verify", { code: "654321" })
  assert.equal(account.groups[0].rows[0].detail, email)
  assert.deepEqual(flow.calls, [
    ["status", {}],
    ["signUp", { email, password }],
    ["verify", { email, code }],
    ["verify", { email, code: "654321" }]
  ])
})

test("signup delivery failure allows resend with no code and back returns to signup", async () => {
  const flow = fixture(signedOut, { reason: "emailDeliveryFailed" }, sent)
  const signup = await flow.press(await flow.open(), "Create Account")
  const verify = await flow.press(signup, "Create", { email: input, password })
  assert.match(verify.note, /send your code/)
  const resend = await flow.press(verify, "Resend Code")
  assert.equal(flow.calls.length, 2)
  const next = await flow.press(resend, "Send")
  assert.match(next.note, /new code/)
  const previous = await flow.back(next)
  assert.equal(previous.title, "Create Account")
  assert.equal(previous.fields[0].value, email)
  assert.equal((await flow.back(previous)).title, "Sign In")
  assert.deepEqual(flow.calls, [
    ["status", {}],
    ["signUp", { email, password }],
    ["resendVerification", { email }]
  ])
})

test("unverified login automatically resends once and keeps verification available on delivery failure", async () => {
  const flow = fixture(signedOut, unverified, failure)
  const verify = await flow.press(await flow.open(), "Sign In", { email: input, password })
  assert.equal(verify.title, "Verify Email")
  assert.match(verify.note, /send your code/)
  const login = await flow.back(verify)
  assert.equal(login.title, "Sign In")
  assert.equal(login.fields[0].value, email)
  assert.deepEqual(flow.calls, [
    ["status", {}],
    ["signIn", { email, password }],
    ["resendVerification", { email }]
  ])
})

test("reset and its resend use the reset operation and success requires a fresh sign-in", async () => {
  const flow = fixture(signedOut, failure, sent, sent, failure, sent)
  const forgot = await flow.press(await flow.open(), "Forgot Password?", { email: input })
  const failed = await flow.press(forgot, "Send")
  assert.match(failed.note, /send your code/)
  const first = await flow.press(failed, "Send")
  assert.match(first.note, /If an account exists/)
  const again = await flow.press(first, "Resend Code")
  const form = await flow.press(again, "Send")
  assert.match(form.note, /new code/)
  const retry = await flow.press(form, "Reset", { code, password })
  assert.match(retry.note, /try again/i)
  const updated = await flow.press(retry, "Reset", { code, password })
  assert.equal(updated.title, "Password Updated")
  assert.deepEqual(updated.fields, [])
  const login = await flow.press(updated, "Sign In")
  assert.equal(login.fields[0].value, email)
  assert.deepEqual(flow.calls, [
    ["status", {}],
    ["requestPasswordReset", { email }],
    ["requestPasswordReset", { email }],
    ["requestPasswordReset", { email }],
    ["resetPassword", { email, code, password }],
    ["resetPassword", { email, code, password }]
  ])
})

test("email validation applies Swift structure, whitespace and normalized character limits", async () => {
  const flow = fixture(signedOut, failure)
  let login = await flow.open()
  for (const bad of [
    "@example.com",
    "a@b@c.d",
    "a@localhost",
    "x y@a.b",
    "x".repeat(251) + "@a.b"
  ]) {
    login = await flow.press(login, "Sign In", { email: bad, password })
    assert.match(login.note, /valid email/)
  }
  const longest = "é".repeat(250) + "@a.b"
  const retry = await flow.press(login, "Sign In", { email: longest, password })
  assert.match(retry.note, /Couldn’t sign in/)
  assert.deepEqual(flow.calls, [
    ["status", {}],
    ["signIn", { email: longest, password }]
  ])
})

test("signup and reset count graphemes and both code forms require six ASCII digits", async () => {
  const flow = fixture(signedOut, sent, sent, sent)
  let signup = await flow.press(await flow.open(), "Create Account", { email })
  signup = await flow.press(signup, "Create", { password: "🍎".repeat(7) })
  assert.match(signup.note, /8 to 128/)
  const minimum = "🍎".repeat(8)
  let verify = await flow.press(signup, "Create", { password: minimum })
  for (const invalid of ["12345", "1234567", "１２３４５６", "12345a"]) {
    verify = await flow.press(verify, "Verify", { code: invalid })
    assert.match(verify.note, /six-digit/)
  }
  const login = await flow.back(await flow.back(verify))
  const forgot = await flow.press(login, "Forgot Password?")
  let reset = await flow.press(forgot, "Send")
  reset = await flow.press(reset, "Reset", { code: "1234", password })
  assert.match(reset.note, /six-digit/)
  reset = await flow.press(reset, "Reset", { code, password: "x".repeat(129) })
  assert.match(reset.note, /8 to 128/)
  const maximum = "e\u0301".repeat(128)
  await flow.press(reset, "Reset", { code, password: maximum })
  assert.deepEqual(flow.calls, [
    ["status", {}],
    ["signUp", { email, password: minimum }],
    ["requestPasswordReset", { email }],
    ["resetPassword", { email, code, password: maximum }]
  ])
})

test("the service rejects unsupported secret entry, missing passwords and navigation with a secret", async () => {
  const service = settingsService(
    { account: () => personalAccount(async () => signedOut) },
    { write() {} }
  )
  await expectFailure(service, start, "unavailable")
  const flow = fixture(signedOut)
  const login = await flow.open()
  assert.deepEqual(flow.service(line(submit(login, "Sign In", { email }))), rejected)
  assert.deepEqual(
    flow.service(line(submit(login, "Create Account", { email, password }))),
    rejected
  )
  assert.deepEqual(flow.calls, [["status", {}]])
})

test("resumed login verifies with the normalized address and only asks for a code", async () => {
  const flow = fixture(signedOut, unverified, sent, signedIn)
  const verify = await flow.press(await flow.open(), "Sign In", { email: input, password })
  assert.match(verify.note, /new code/)
  assert.deepEqual(
    verify.fields.map(({ key }) => key),
    ["code"]
  )
  const account = await flow.press(verify, "Verify", { code })
  assert.equal(account.groups[0].rows[0].detail, email)
  assert.deepEqual(flow.calls, [
    ["status", {}],
    ["signIn", { email, password }],
    ["resendVerification", { email }],
    ["verify", { email, code }]
  ])
})

test("invalid signup and reset addresses stay local and signup rejection keeps the form usable", async () => {
  const flow = fixture(signedOut, { ok: false, message: "private-message" })
  const signup = await flow.press(await flow.open(), "Create Account")
  const invalid = await flow.press(signup, "Create", { email: "missing.domain", password })
  assert.match(invalid.note, /valid email/)
  const retry = await flow.press(invalid, "Create", { email: input, password })
  assert.equal(retry.title, "Create Account")
  assert.equal(retry.fields[0].value, email)
  const forgot = await flow.press(await flow.back(retry), "Forgot Password?")
  const again = await flow.press(forgot, "Send", { email: "a@b" })
  assert.match(again.note, /valid email/)
  assert.deepEqual(flow.calls, [
    ["status", {}],
    ["signUp", { email, password }]
  ])
})

test("canceling a reset resend and navigating back never sends another code", async () => {
  const flow = fixture(signedOut, sent)
  const forgot = await flow.press(await flow.open(), "Forgot Password?")
  const form = await flow.press(forgot, "Send", { email: input })
  const confirmation = await flow.press(form, "Resend Code")
  const restored = await flow.back(confirmation)
  assert.deepEqual(
    restored.fields.map(({ key }) => key),
    ["code", "password"]
  )
  const previous = await flow.back(restored)
  assert.equal(previous.fields[0].value, email)
  assert.equal((await flow.back(previous)).title, "Sign In")
  assert.deepEqual(flow.calls, [
    ["status", {}],
    ["requestPasswordReset", { email }]
  ])
})
