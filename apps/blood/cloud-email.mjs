import { browserOptions } from "./cloud-browser.mjs"

export async function personalAccount(request, back) {
  async function send(op, fields = {}) {
    try {
      return await request(op, fields)
    } catch {
      return undefined
    }
  }

  const flow = {
    send,
    back: () => back(),
    reload: () => personalAccount(request, back),
    show: (result) => (authorized(result) ? account(flow, result) : unavailable(flow))
  }
  const status = await send("status")
  if (status?.user === null) return signIn(flow)
  if (authorized(status)) return account(flow, status)
  return unavailable(flow, issue(status))
}

function issue(result, fallback) {
  switch (result?.reason) {
    case "storageFailed":
      return "Blood couldn’t access your session in Keychain. Check Keychain access and try again."
    case "emailUnavailable":
      return "Email sign-in is unavailable. Check your connection and try again."
    case "rateLimited":
      return "Too many requests. Wait a moment and try again."
    default:
      return fallback
  }
}

const providers = [
  ["github", "GitHub"],
  ["apple", "Apple"],
  ["credential", "Email and Password"]
]
const deliveryFailure = "Couldn’t send your code. Please try again."
const terms =
  "By creating an account, you agree to our Terms of Service and acknowledge our Privacy Policy."
const passwordHint = "Use 8 to 128 characters for your password."
const invalidEmail = "Enter a valid email address."
const invalidCode = "Enter the six-digit verification code."
const characters = new Intl.Segmenter("en", { granularity: "grapheme" })

function authorized(result) {
  return typeof result?.user?.id === "string" && !!result.user.id.trim()
}

function unavailable(flow, note = "Couldn’t check your Cloud account.") {
  return {
    title: "Codevisor Cloud",
    note,
    actions: [{ title: "Try Again", run: flow.reload }],
    back: flow.back
  }
}

function account(flow, { user, providers: linked, agents }) {
  const name = displayText(user.name)
  const email = displayText(user.email)
  const identity = { title: name || email || "Signed in", detail: name ? email : "" }
  const more =
    Array.isArray(linked) && ["apple", "github"].some((id) => !linked.includes(id))
      ? [{ title: "Connect Account…", run: () => browserOptions(flow, user, linked) }]
      : []
  return {
    title: "Codevisor Cloud",
    groups: [
      { title: "Signed In", rows: [identity] },
      connections(linked),
      ...(typeof agents === "function" ? [agents(flow.reload)] : []),
      deletion(flow, user, email || name)
    ],
    actions: [
      { title: "Refresh", run: flow.reload },
      ...more,
      {
        title: "Sign Out",
        confirm:
          "Sign out of Blood on this Mac? This leaves the machine’s Cloud connection unchanged.",
        destructive: true,
        change: () => signOut(flow, user.id)
      }
    ],
    back: flow.back
  }
}

function deletion(flow, user, label) {
  const target = label ? "the Cloud account for " + label : "this Cloud account"
  return {
    title: "Delete Account",
    rows: [
      {
        title: "Delete Cloud Account",
        detail: "Local files and chats will stay on your machines.",
        actions: [
          {
            title: "Delete Account",
            destructive: true,
            confirm:
              "Permanently delete " +
              target +
              "? This disconnects all your machines and deletes your Cloud data. Local files and chats stay on your machines. This can’t be undone.",
            change: () => removeAccount(flow, user.id)
          }
        ]
      }
    ]
  }
}

async function removeAccount(flow, userId) {
  const result = await flow.send("deleteAccount", { userId })
  const deleted = result?.deleted === true && result.user === null
  if (deleted) return signIn(flow, "", "Your Cloud account has been deleted.")
  let note =
    "Blood couldn’t confirm whether your account was deleted. Check your account before trying again."
  switch (result?.reason) {
    case "signInAgain":
      note = "Sign out and sign in again before deleting your Cloud account."
      break
    case "checkAccount":
      note = "Blood couldn’t verify the signed-in account. No deletion request was sent."
      break
    case "cleanupFailed":
      note =
        "Your Cloud account was deleted, but Blood couldn’t remove the old sign-in from Keychain. Check Keychain access and refresh."
      break
    default:
      note = issue(result, note)
  }
  return {
    title: "Codevisor Cloud",
    note,
    actions: [{ title: "Refresh", run: flow.reload }],
    back: flow.back
  }
}

function displayText(value) {
  if (
    typeof value !== "string" ||
    value.length > 512 ||
    value.includes("\0") ||
    !value.isWellFormed()
  )
    return ""
  return value.trim()
}

function connections(linked) {
  const title = "Connected Accounts"
  if (!Array.isArray(linked)) return { title, note: "Couldn’t load connected accounts." }

  const rows = providers
    .filter(([id]) => linked.includes(id))
    .map(([, label]) => ({ title: label, value: "Connected" }))
  if (!rows.length) return { title, note: "No connected accounts." }
  return { title, rows }
}

async function signOut(flow, userId) {
  const result = await flow.send("signOut", { userId })
  if (result?.user === null) return signIn(flow)
  return unavailable(flow, "Couldn’t confirm sign-out. Check your Cloud account again.")
}

function signIn(
  flow,
  email = "",
  note = "When you sign in, Blood syncs plugin permissions you approved on this Mac."
) {
  return {
    title: "Sign In",
    note,
    fields: [emailField(email), passwordField()],
    actions: [
      { title: "Sign In", change: (values) => login(flow, values) },
      { title: "Forgot Password?", run: (values) => forgotPassword(flow, values.email) },
      { title: "Create Account", run: (values) => signUp(flow, values.email) },
      { title: "More Sign-In Options…", run: () => browserOptions(flow) }
    ],
    back: flow.back
  }
}

async function login(flow, { email: input, password }) {
  const email = normalizedEmail(input)
  if (!email) return signIn(flow, input, invalidEmail)
  if (!password) return signIn(flow, email, "Enter your password.")

  const result = await flow.send("signIn", { email, password })
  if (authorized(result)) return account(flow, result)
  if (result?.reason === "emailNotVerified") return resend(flow, email, signIn)
  return signIn(
    flow,
    email,
    issue(result, "Couldn’t sign in. Check your email and password and try again.")
  )
}

function signUp(flow, email, note) {
  return {
    title: "Create Account",
    note,
    groups: [{ note: terms }],
    fields: [emailField(email), passwordField("Password", passwordHint)],
    actions: [{ title: "Create", change: (values) => createAccount(flow, values) }],
    back: (values) => signIn(flow, values.email)
  }
}

async function createAccount(flow, { email: input, password }) {
  const email = normalizedEmail(input)
  if (!email) return signUp(flow, input, invalidEmail)
  if (!validPassword(password)) return signUp(flow, email, passwordHint)

  const result = await flow.send("signUp", { email, password })
  if (result?.ok === true) return verification(flow, email, signUp)
  if (result?.reason === "emailDeliveryFailed")
    return verification(flow, email, signUp, deliveryFailure)
  return signUp(flow, email, issue(result, "Couldn’t create your account. Please try again."))
}

function verification(flow, email, previous, note = `Enter the code sent to ${email}.`) {
  return {
    title: "Verify Email",
    note,
    fields: [codeField()],
    actions: [
      { title: "Verify", change: ({ code }) => verify(flow, email, previous, code) },
      resendAction(
        email,
        () => verification(flow, email, previous),
        () => resend(flow, email, previous)
      )
    ],
    back: () => previous(flow, email)
  }
}

async function verify(flow, email, previous, code) {
  if (!validCode(code)) return verification(flow, email, previous, invalidCode)
  const result = await flow.send("verify", { email, code })
  if (authorized(result)) return account(flow, result)
  return verification(
    flow,
    email,
    previous,
    issue(result, "Couldn’t verify your email. Try again or request a new code.")
  )
}

async function resend(flow, email, previous) {
  const result = await flow.send("resendVerification", { email })
  return verification(flow, email, previous, resendNotice(result))
}

function forgotPassword(flow, email, note = "We’ll email you a code to reset your password.") {
  return {
    title: "Reset Password",
    note,
    fields: [emailField(email)],
    actions: [{ title: "Send", change: (values) => requestReset(flow, values.email) }],
    back: (values) => signIn(flow, values.email)
  }
}

async function requestReset(flow, input) {
  const email = normalizedEmail(input)
  if (!email) return forgotPassword(flow, input, invalidEmail)

  const result = await flow.send("requestPasswordReset", { email })
  if (result?.ok !== true) return forgotPassword(flow, email, issue(result, deliveryFailure))
  return resetPassword(flow, email)
}

function resetPassword(
  flow,
  email,
  note = `If an account exists for ${email}, we’ve sent a code.`
) {
  return {
    title: "Reset Password",
    note,
    fields: [codeField(), passwordField("New password", passwordHint)],
    actions: [
      { title: "Reset", change: (values) => reset(flow, email, values) },
      resendAction(
        email,
        () => resetPassword(flow, email),
        () => resendReset(flow, email)
      )
    ],
    back: () => forgotPassword(flow, email)
  }
}

async function resendReset(flow, email) {
  const result = await flow.send("requestPasswordReset", { email })
  return resetPassword(flow, email, resendNotice(result))
}

async function reset(flow, email, { code, password }) {
  if (!validCode(code)) return resetPassword(flow, email, invalidCode)
  if (!validPassword(password)) return resetPassword(flow, email, passwordHint)

  const result = await flow.send("resetPassword", { email, code, password })
  if (result?.ok !== true)
    return resetPassword(
      flow,
      email,
      issue(result, "Couldn’t reset your password. Please try again.")
    )

  return passwordUpdated(flow, email)
}

function passwordUpdated(flow, email) {
  const back = () => signIn(flow, email)
  return {
    title: "Password Updated",
    note: "Sign in with your new password.",
    actions: [{ title: "Sign In", run: back }],
    back
  }
}

function resendAction(email, back, change) {
  return {
    title: "Resend Code",
    run: () => ({
      title: "Resend Code",
      note: `Send a new code to ${email}?`,
      actions: [{ title: "Send", change }],
      back
    })
  }
}

function resendNotice(result) {
  return result?.ok === true ? "A new code is on its way." : issue(result, deliveryFailure)
}

function emailField(value) {
  return { key: "email", title: "Email", placeholder: "you@example.com", value, required: true }
}

function passwordField(title = "Password", placeholder) {
  return { key: "password", title, placeholder, required: true, secret: true }
}

function codeField() {
  return {
    key: "code",
    title: "Verification code",
    placeholder: "6-digit code",
    required: true,
    secret: true
  }
}

function normalizedEmail(input) {
  const email = input?.trim().toLowerCase()
  if (!email || /\p{White_Space}/u.test(email) || !validLength(email, 1, 254)) return undefined
  const parts = email.split("@")
  if (parts.length === 2 && parts[0] && parts[1].includes(".")) return email
  return undefined
}

function validLength(value, minimum, maximum) {
  const iterator = characters.segment(value)[Symbol.iterator]()
  let count = 0
  while (!iterator.next().done) {
    count += 1
    if (count > maximum) return false
  }
  return count >= minimum
}

function validPassword(password) {
  return typeof password === "string" && validLength(password, 8, 128)
}

function validCode(code) {
  return typeof code === "string" && /^[0-9]{6}$/.test(code)
}
