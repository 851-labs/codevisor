import { AsyncLocalStorage } from "node:async_hooks"
import { isIP } from "node:net"

import { builtInHarness } from "./built-in-harness.mjs"
import { validId } from "./records.mjs"

const polling = new AsyncLocalStorage()

function destination(value) {
  if (typeof value !== "string" || !/^https:\/\/[!-~]{1,8184}$/.test(value) || value.includes("\\"))
    return undefined
  const url = URL.parse(value)
  if (!url || url.username || url.password || url.port) return undefined
  const host = url.hostname
  if (
    !host.includes(".") ||
    host.length > 180 ||
    isIP(host) ||
    host.endsWith(".local") ||
    host.endsWith(".localhost") ||
    !host.split(".").every((p) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(p)) ||
    !value.startsWith("https://" + host + "/")
  )
    return undefined
  return { host, url: url.href }
}

export function signInPage(page, panel, enabled, index) {
  if (page.authPending !== true) {
    if (page.authUrl !== undefined) throw new Error("Sign-in has ended.")
    return undefined
  }
  if (!enabled || panel.tab !== "harnesses" || panel.back)
    throw new Error("No sign-in in progress.")
  panel.auth_pending = true
  for (const group of panel.groups)
    for (const row of group.rows)
      if (
        (row.title === "Code" || row.title === "Device code") &&
        row.actions.length === 0 &&
        row.value.length >= 4 &&
        row.value.length <= 16 &&
        /^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(row.value)
      )
        row.device_code = true
  const visit = destination(page.authUrl)
  if (visit) {
    if (panel.actions.length >= 6) throw new Error("Too many sign-in actions.")
    panel.actions.unshift({
      id: index + 1,
      title: "Open Browser…",
      confirm: "Continue signing in at " + visit.host + " in your default browser?",
      auth_host: visit.host
    })
  } else if (page.authUrl !== undefined) {
    panel.note = "This sign-in link can’t be opened. Cancel sign-in and check the provider."
  }
  if (page.observe && panel.fields.length) throw new Error("Cannot refresh while editing.")
  const observe =
    typeof page.observe === "function" ? () => polling.run(true, page.observe) : undefined
  if (observe) panel.watch_ms = 2000
  return { pending: true, visit, observe }
}

const flow = /^harnesses\/(opencode|pi)\/auth-flows\/[a-zA-Z0-9_-]{1,128}$/
const provider =
  /^harnesses\/(?:opencode\/accounts\/[a-zA-Z0-9_-]{1,128}|pi)\/providers\/[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,127}$/

export function providerStatus(path) {
  return typeof path === "string" && flow.test(path)
}

export function signInWrite(method, path, status, confirmed) {
  if (typeof path !== "string" || /[\r\n]/.test(path)) return false
  if (confirmed) {
    if (method === "DELETE" && status === 204 && (provider.test(path) || flow.test(path)))
      return true
    if (
      method === "POST" &&
      ((status === 201 && path.endsWith("/login") && provider.test(path.slice(0, -6))) ||
        (status === 200 && path.endsWith("/answer") && flow.test(path.slice(0, -7))))
    )
      return true
  }
  const [prefix, id, resource, account, ...rest] = path.split("/")
  if (
    prefix !== "harnesses" ||
    resource !== "accounts" ||
    !builtInHarness(id) ||
    id === "opencode" ||
    id === "pi"
  )
    return false
  if (account === undefined)
    return (
      confirmed &&
      method === "POST" &&
      status === 201 &&
      ["codex", "claude-code", "antigravity", "muse-code"].includes(id)
    )
  if (!validId(account)) return false
  const suffix = rest.join("/")
  if (method === "POST" && suffix === "auth/probe" && status === 200)
    return confirmed || polling.getStore() === true
  if (!confirmed) return false
  if (method === "DELETE" && status === 204) {
    if (!rest.length) return account !== "default" && !/^shared-/i.test(account)
    return rest.length === 2 && rest[0] === "login" && validId(rest[1])
  }
  if (method !== "POST") return false
  if (suffix === "login") return status === 201
  if (suffix === "logout") return status === 200
  return (
    status === 200 &&
    rest.length === 3 &&
    rest[0] === "login" &&
    validId(rest[1]) &&
    rest[2] === "answer"
  )
}
