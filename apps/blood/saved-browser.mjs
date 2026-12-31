import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { validId } from "./records.mjs"
import { completeListing } from "./sidebar-arrivals.mjs"
import { sidebarResources } from "./sidebar.mjs"

export function savedBrowserRoute(route) {
  return (
    typeof route === "string" &&
    /^@saved-page:[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/.test(route)
  )
}

function destination(metadata, origin) {
  if (typeof origin !== "string" || !origin || typeof metadata !== "string") return undefined
  let href
  try {
    href = JSON.parse(metadata)?.url
  } catch {
    return undefined
  }
  if (
    typeof href !== "string" ||
    href.length > 8192 ||
    href.trim() !== href ||
    /[\p{Cc}\p{Cf}\\]/u.test(href) ||
    !/^https?:\/\/[^/?#@\\]+(?:[/?#]|$)/i.test(href)
  )
    return undefined
  const url = URL.parse(href)
  if (
    !url ||
    !["http:", "https:"].includes(url.protocol) ||
    url.origin !== origin ||
    url.href.length > 8192 ||
    url.href === origin + "/" ||
    url.username ||
    url.password ||
    url.port === "0" ||
    url.hostname === "attachments.codevisor.invalid" ||
    !url.href.startsWith(origin + "/")
  )
    return undefined
  try {
    if (/[\p{Cc}\p{Cf}\\]/u.test(decodeURIComponent(url.href))) return undefined
    const fields = decodeURIComponent(url.search + url.hash)
    if (fields.includes("%")) return undefined
    for (const part of fields.split(/[?&#;]/)) {
      const key = part.split("=", 1)[0].replaceAll("+", " ").trim().toLowerCase()
      if (
        /^(code|state|key|pass|auth|sig|session|sessionid|nonce|pwd|jwt|ticket|oauth_verifier|code_verifier|samlrequest|samlresponse|authorization)$/.test(
          key
        ) ||
        /(token|password|secret|credential|api[-_]?key|access[-_]?key|signature)/.test(key)
      )
        return undefined
    }
  } catch {
    return undefined
  }
  return url.href
}

function resolvePage(owners, workspace, tab, origin) {
  const id = tab.slice("browser:".length)
  if (!validId(workspace) || !validId(id) || tab !== "browser:" + id) return undefined
  const scope = owners.workspace(workspace)
  const page = owners.page(workspace, tab)
  const pane = owners.panes.get(id)
  if (
    !scope ||
    !page ||
    !pane ||
    pane.deletedAt ||
    pane.isArchived ||
    pane.retiredAt ||
    pane.archivedAt
  )
    return undefined
  const address = destination(pane.metadata, origin)
  return address ? { scope, page, address } : undefined
}

export function savedBrowserPages({ info, navigation, view }, get) {
  const tokens = new Map()
  if (view.browser_access && completeListing(navigation)) {
    const owners = sidebarResources(navigation, info)
    for (const w of view.workspaces) {
      if (w.archived || w.browser_disabled) continue
      for (const tab of w.tabs ?? []) {
        if (tab.kind !== "browser" || tab.browser_disabled) continue
        const target = resolvePage(owners, w.id, tab.id, tab.detail)
        if (!target) continue
        const token = randomUUID()
        tab.saved_page = token
        tokens.set("@saved-page:" + token, {
          workspace: w.id,
          tab: tab.id,
          origin: tab.detail,
          target
        })
      }
    }
  }
  return async function open(route) {
    const original = tokens.get(route)
    if (!original || !view.browser_access) return { route, ok: false }
    const { workspace, tab, origin, target } = original
    const row = view.workspaces.find((w) => w.id === workspace)
    const valid = () =>
      view.browser_access &&
      row &&
      !row.archived &&
      !row.browser_disabled &&
      row.tabs?.some(
        (t) =>
          t.id === tab &&
          !t.browser_disabled &&
          "@saved-page:" + t.saved_page === route &&
          t.detail === origin
      )
    try {
      if (valid()) {
        const fresh = await get("navigation")
        if (
          completeListing(fresh) &&
          valid() &&
          isDeepStrictEqual(
            target,
            resolvePage(sidebarResources(fresh, info), workspace, tab, origin)
          )
        )
          return { route, ok: true, link_address: target.address }
      }
    } catch {
      return { route, ok: false }
    }
    return { route, ok: false }
  }
}
