import { isDeepStrictEqual } from "node:util"

import { validId } from "./records.mjs"
import { answerForm } from "./settings-provider-prompts.mjs"

const loginPages = new Map([
  ["openai", ["auth.openai.com/oauth/authorize", "auth.openai.com/codex/device"]],
  [
    "anthropic",
    [
      "claude.ai/oauth/authorize",
      "console.anthropic.com/oauth/authorize",
      "platform.claude.com/oauth/authorize"
    ]
  ],
  ["github-copilot", ["github.com/login/device", "github.com/login/oauth/authorize"]],
  ["google", ["accounts.google.com/o/oauth2/auth", "accounts.google.com/o/oauth2/v2/auth"]],
  ["xai", ["auth.x.ai/oauth2/authorize"]],
  [
    "opencode",
    ["opencode.ai/console/authorize", "opencode.ai/console/device", "console.opencode.ai/authorize"]
  ]
])
const aliases = new Map([
  ["openai-codex", "openai"],
  ["google-gemini-cli", "google"],
  ["google-antigravity", "google"],
  ["github-copilot-enterprise", "github-copilot"],
  ["claude-agent", "anthropic"]
])

function loginPage(providerId, value) {
  if (typeof value !== "string" || !/^https:\/\/[a-z0-9.-]+\/[!-~]{1,4048}$/.test(value))
    return undefined
  if (/[\\#]/.test(value) || !URL.canParse(value)) return undefined
  const url = new URL(value)
  const pages = loginPages.get(aliases.get(providerId) ?? providerId)
  const path = url.host + url.pathname.replace(/\/$/, "")
  if (!pages?.includes(path) || url.href !== value) return undefined
  return value
}

function browserStep(flow) {
  const event = flow.event
  if (event?.type === "device_code") {
    const code = event.userCode
    const url = loginPage(flow.providerId, event.verificationUrl)
    if (
      typeof code === "string" &&
      /^[A-Z0-9]{2,8}(?:-[A-Z0-9]{2,8})?$/.test(code) &&
      code !== flow.id
    )
      return { url, code }
    return { url }
  }
  if (event?.type === "auth_url") return { url: loginPage(flow.providerId, event.url) }
  if (!["auto", "code"].includes(flow.authorization?.method)) return {}
  return { url: loginPage(flow.providerId, flow.authorization.url) }
}

function validate(access, providerId, flow, expected) {
  if (!validId(flow?.id) || (expected && flow.id !== expected)) throw new Error()
  if (flow.providerId !== providerId || flow.accountId !== access.accountId) throw new Error()
  if (!["running", "waiting", "error", "complete"].includes(flow.state)) throw new Error()
  if (access.id === "pi" && flow.authorization !== undefined) throw new Error()
  if (access.id === "opencode" && (flow.prompt !== undefined || flow.event !== undefined))
    throw new Error()
  return structuredClone(flow)
}

const uncertain = "Couldn’t confirm the provider change. Refresh before trying again."

export function providerActions(access, protect, reload, title) {
  function finish(note) {
    return protect({
      title,
      note,
      groups: [],
      back: reload,
      actions: [{ title: "Refresh", run: reload }]
    })
  }

  async function remove(provider, path) {
    try {
      await access.recheck(provider)
      await access.send("DELETE", path, undefined, 204)
      await access.confirm(provider.id, undefined)
      return finish("Provider credential removed.")
    } catch {
      return finish(uncertain)
    }
  }

  async function start(provider, path, type, body) {
    try {
      await access.recheck(provider)
      const receipt = await access.send("POST", path + "/login", body, 201)
      const flow = validate(access, provider.id, receipt)
      const session = { access, protect, finish, title, type, providerId: provider.id }
      if (access.id === "pi") session.piProvider = provider
      return await advance(session, flow)
    } catch {
      return finish(uncertain)
    }
  }

  return { start, remove }
}

async function advance(session, flow) {
  const { finish, access, providerId, type } = session
  if (flow.state === "error")
    return finish("Provider sign-in failed. Refresh to check the connection.")
  if (flow.state === "complete") {
    access.refresh()
    await access.confirm(providerId, type)
    return finish("Provider sign-in complete.")
  }
  await access.scope()
  return pending(session, flow)
}

function pending(session, flow, warning) {
  const { access, providerId, finish } = session
  const path = "harnesses/" + access.id + "/auth-flows/" + encodeURIComponent(flow.id)
  const handlers = { check, change, cancel }

  async function current() {
    const result = await access.read(path)
    return validate(access, providerId, result, flow.id)
  }

  async function check() {
    let latest
    try {
      latest = await access.read(path)
    } catch {
      return interrupted(
        session,
        handlers,
        "Couldn’t read sign-in progress. Check the status before continuing."
      )
    }
    try {
      return await advance(session, validate(access, providerId, latest, flow.id))
    } catch {
      return finish(
        "Couldn’t verify this sign-in. Refresh to check the provider before starting again."
      )
    }
  }

  async function change(value) {
    if (typeof value !== "string" || !value.trim())
      return pending(session, flow, "Enter a response to continue.")
    try {
      if (session.piProvider) await access.recheck(session.piProvider)
      else await access.scope()
      const latest = await current()
      if (!isDeepStrictEqual(latest, flow)) return await advance(session, latest)
      const body = access.id === "pi" ? { value } : { code: value }
      let next
      try {
        next = await access.send("POST", path + "/answer", body, 200)
      } catch {
        return interrupted(
          session,
          handlers,
          "Couldn’t confirm the response. Check status before sending another."
        )
      }
      return await advance(session, validate(access, providerId, next, flow.id))
    } catch {
      return finish(uncertain)
    }
  }

  async function cancel() {
    try {
      await access.scope()
      const latest = await current()
      if (["complete", "error"].includes(latest.state)) return await advance(session, latest)
      await access.send("DELETE", path, undefined, 204)
      return finish("Sign-in cancelled.")
    } catch {
      return finish("Couldn’t confirm cancellation. Refresh to check the provider.")
    }
  }

  return render(session, flow, handlers, warning)
}

function cancellation(title, change) {
  return {
    title: "Cancel Sign-In",
    authCancel: true,
    destructive: true,
    confirm: "Cancel the sign-in to " + title + "?",
    change
  }
}

function interrupted({ title, protect }, { check, cancel }, note) {
  return protect({
    title,
    note,
    groups: [],
    authPending: true,
    actions: [{ title: "Check Status", run: check }, cancellation(title, cancel)]
  })
}

function render({ title, protect }, flow, { check, change, cancel }, warning) {
  const { url, code } = browserStep(flow)
  const groups = []
  const actions = []
  const page = { title, groups, actions, authPending: true }
  if (url) page.authUrl = url
  if (code)
    groups.push({
      title: "Copy into the provider’s sign-in page",
      rows: [{ title: "Device code", value: code }]
    })
  let form
  if (flow.state === "waiting")
    form = answerForm(flow, {
      title: "Continue",
      confirm: "Send this response to continue signing in to " + title + "?",
      change
    })
  if (form?.group) groups.push(form.group)
  if (form?.field) page.fields = [form.field]
  if (form?.action) actions.push(form.action)
  if (page.fields) actions.push({ title: "Check Status", run: check })
  else page.observe = check
  actions.push(cancellation(title, cancel))
  page.note = warning ?? progress(flow, form, url)
  return protect(page)
}

function progress(flow, form, url) {
  if (flow.state === "waiting" && !form)
    return "This provider step isn’t supported. Cancel to exit."
  if (url) return "Continue in your browser, then return here to finish signing in."
  if (form) return "Answer the provider’s request to continue."
  if (flow.authorization || flow.event?.type === "auth_url" || flow.event?.type === "device_code")
    return "Settings couldn’t verify the provider’s browser link."
  return "Waiting for provider sign-in…"
}
