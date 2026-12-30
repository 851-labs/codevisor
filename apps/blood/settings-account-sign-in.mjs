import { isDeepStrictEqual } from "node:util"

import { loginFlow, secretValue } from "./settings-account-methods.mjs"
import { account, changedAccount, satisfied } from "./settings-account-roster.mjs"

const signInLimitMs = 10 * 60 * 1000
const unverified = "Couldn’t verify sign-in. Check Accounts before trying again."
const cancellationUnconfirmed = "Couldn’t confirm cancellation. Check Accounts before trying again."
const cancelled = "Sign-in cancelled."
const expired = "Sign-in timed out. Check Accounts before starting again."

export function signInPage(client, state, item) {
  const { target } = state
  const name = [item.title, item.email].filter(Boolean).join(" · ")
  const title = "Sign in to " + target.title
  const groups = [{ title: "Account", rows: [{ title: name }] }]
  const actions = target.methods.map((method) => {
    const warning = "The account may sync to other machines and become active for existing chats."
    const submit = (fields) => start(client, state, item.row, method, fields)
    if (method.kind !== "apiKey")
      return {
        title: method.title,
        confirm: `Start ${target.title} sign-in for “${name}” on this machine? ${warning}`,
        change: client.once(submit)
      }
    return {
      title: method.title,
      run: client.once(async () => {
        await client.recheck(state)
        return {
          title,
          groups,
          fields: [secretField("apiKey", "API Key")],
          actions: [
            {
              title: "Sign In",
              confirm: `Save this API key for “${name}” and sign in to ${target.title}? ${warning}`,
              change: client.once(submit)
            }
          ],
          back: client.once(client.reload)
        }
      })
    }
  })
  return {
    title,
    groups,
    note: "Choose how to sign in.",
    actions,
    back: client.once(client.reload)
  }
}

function secretField(key, title) {
  return { key, title, secret: true, required: true }
}

async function start(client, state, row, method, fields) {
  try {
    const body = { methodId: method.id }
    if (method.kind === "apiKey") {
      body.apiKey = secretValue(fields?.apiKey)
      if (!body.apiKey) return result(client, "Enter a valid API key to sign in.")
    }
    await client.recheck(state)
    const path = "/" + encodeURIComponent(row.id)
    const { receipt, latest } = await client.exchange(state, "POST", path + "/login", body, 201)
    const flow = loginFlow(receipt, row.id, method)
    const next = progress(state, row, latest)
    if (satisfied(next)) return finished(client, next)
    if (flow.kind === "complete" || failed(row, next)) return result(client, unverified)
    return pending(client, {
      flow,
      path,
      state: latest,
      row: next,
      deadline: performance.now() + signInLimitMs
    })
  } catch {
    return result(client, unverified)
  }
}

function progress(state, row, latest) {
  if (!isDeepStrictEqual(state.target, latest.target)) throw new Error()
  const next = changedAccount(state, row, latest.accounts, true)
  if (satisfied(next)) return next
  if (!isDeepStrictEqual({ ...row, authState: next.authState }, next)) throw new Error()
  return next
}

function pending(client, step, warning) {
  const page = { title: "Sign in to " + step.state.target.title, authPending: true, actions: [] }
  function advance(operation) {
    return client.once((values) => {
      const active = step
      step = undefined
      delete page.authUrl
      delete page.groups
      return proceed(client, active, operation, values)
    })
  }

  const cancel = {
    title: "Cancel Sign-In",
    destructive: true,
    confirm: "Cancel this sign-in on this machine? The account will stay in Accounts.",
    authCancel: true,
    change: advance(cancelLogin)
  }
  const { kind, url, userCode } = step.flow
  if (kind === "unsupported") {
    page.note = "Couldn’t verify this sign-in link or code. Cancel sign-in and check the provider."
  } else if (kind === "pasteCode") {
    page.note = warning ?? "Approve the request in your browser, then paste the code it shows you."
    page.fields = [secretField("code", "Code")]
    page.actions.push({
      title: "Continue",
      confirm: "Submit this code to finish signing in on this machine?",
      change: advance(answer)
    })
  } else {
    page.note = "Finish signing in with your browser. This page updates automatically."
    if (kind === "deviceCode") {
      page.note = "Copy this code and enter it on the sign-in page in your browser."
      page.groups = [{ title: "Device sign-in", rows: [{ title: "Code", value: userCode }] }]
    }
    page.observe = advance(probe)
  }
  if (url) Object.defineProperty(page, "authUrl", { configurable: true, value: url })
  page.actions.push(cancel)
  return page
}

async function proceed(client, step, operation, values) {
  const failure = operation === cancelLogin ? cancellationUnconfirmed : unverified
  try {
    const state = await client.load()
    const row = progress(step.state, step.row, state)
    if (satisfied(row)) return finished(client, row)
    if (performance.now() >= step.deadline && operation !== cancelLogin)
      return result(client, expired)
    if (failed(step.row, row)) return result(client, failure)
    return await operation(client, { ...step, row, state }, values)
  } catch {
    return result(client, failure)
  }
}

function failed(previous, row) {
  return (
    row.authState !== previous.authState &&
    ["error", "expired", "unavailable"].includes(row.authState)
  )
}

async function probe(client, step) {
  const { state, path, row } = step
  const { receipt, latest } = await client.exchange(state, "POST", path + "/auth/probe", {}, 200)
  const next = progress(state, row, latest)
  if (!isDeepStrictEqual(account(receipt, state.target.id), next)) throw new Error()
  if (satisfied(next)) return finished(client, next)
  if (!["checking", "unauthenticated"].includes(next.authState)) return result(client, unverified)
  return pending(client, { ...step, row: next, state: latest })
}

function loginPath(step) {
  return step.path + "/login/" + encodeURIComponent(step.flow.id)
}

async function answer(client, step, values) {
  const code = secretValue(values?.code)
  if (!code) return pending(client, step, "Paste the code shown in your browser.")
  const path = loginPath(step) + "/answer"
  const { receipt, latest } = await client.exchange(step.state, "POST", path, { code }, 200)
  if (
    receipt?.id !== step.flow.id ||
    receipt.accountId !== step.row.id ||
    receipt.kind !== "complete"
  )
    throw new Error()
  const next = progress(step.state, step.row, latest)
  if (!satisfied(next)) return result(client, unverified)
  return finished(client, next)
}

async function cancelLogin(client, step) {
  const { receipt, latest } = await client.exchange(
    step.state,
    "DELETE",
    loginPath(step),
    undefined,
    204
  )
  if (receipt !== undefined) throw new Error()
  const next = progress(step.state, step.row, latest)
  if (satisfied(next)) return finished(client, next)
  return result(client, cancelled)
}

function finished(client, row) {
  if (row.authState === "notRequired") return result(client, "Sign-in isn’t required.")
  return result(client, "Signed in.")
}

function result(client, note) {
  const back = client.once(client.reload)
  return { title: "Sign In", note, actions: [{ title: "View Accounts", run: back }], back }
}
