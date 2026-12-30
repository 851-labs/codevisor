import { isDeepStrictEqual } from "node:util"

import { identifier, plainText } from "./question-fields.mjs"
import { timestamp } from "./records.mjs"

const pageSize = 200
const subscriptions = "plugins/events/subscriptions"
const credential =
  /\b(?:bearer|basic)\s+\S|(?:token|password|secret|api[_ -]?key|authorization)["']?\s*[:=]/i
const sensitive =
  /\b(?:gh[pousr]_|github_pat_|glpat-|sk-|xox[abprs]-|npm_|pypi-|AKIA|ASIA|AIza|eyJ[\w-]+\.)[\w-]+/i
const location =
  /[/\\]|\b(?:www\.|(?:https?|file|data|javascript|mailto):)|(?:^|\s)--?\w|%[a-f\d]{2}/iu
const privateId = /\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/i

export function visible(value, limit) {
  if (typeof value !== "string" || /[\p{Cf}\p{Cs}]/u.test(value)) return ""
  const text = value.replace(/[\p{Cc}\s]+/gu, " ").trim()
  const normalized = text.normalize("NFKC")
  if (credential.test(normalized) || sensitive.test(normalized)) return ""
  if (location.test(normalized) || privateId.test(normalized)) return ""
  if (text.length <= limit) return text
  return text.slice(0, limit - 1).toWellFormed() + "…"
}

export function pathId(id) {
  if (!identifier(id) || id === "." || id === "..") return undefined
  return encodeURIComponent(id)
}

export function listPage(title, groups, offset, open, parent) {
  const count = groups.reduce((sum, group) => sum + group.rows.length, 0)
  const last = Math.max(0, Math.ceil(count / pageSize) - 1) * pageSize
  const start = Math.min(offset, last)
  const end = start + pageSize
  const page = { title, groups: [] }
  let index = 0
  for (const group of groups) {
    const rows = group.rows.slice(Math.max(0, start - index), Math.max(0, end - index))
    if (rows.length) page.groups.push({ ...group, rows })
    index += group.rows.length
  }
  if (parent) page.back = parent
  if (start) page.back = () => open(start - pageSize)
  if (end < count) page.actions = [{ title: "More", run: () => open(end) }]
  return page
}

export function pluginLists(plugin, context) {
  const rows = capabilityLinks(plugin, context)
  if (plugin.identity.catalogId) rows.push(accountLink(plugin, context))
  if (plugin.kind === "managed" && plugin.eventsLocal) {
    rows.push(collectionLink(automations(plugin), context))
  }
  if (!rows.length) return []
  return [{ title: "Details", rows }]
}

function capabilityLinks(plugin, context) {
  const digest = plugin.capabilities ?? {}
  const rows = []
  for (const [key, title] of [
    ["tools", "Tools"],
    ["skills", "Skills"],
    ["events", "Events"],
    ["panes", "Panes"]
  ]) {
    const items = digest[key]
    if (!Array.isArray(items) || !items.length) continue
    const open = (offset = 0) => {
      const list = items.map((item) => capability(item, key))
      return listPage(title, [{ title: plugin.title, rows: list }], offset, open, context.reopen)
    }
    rows.push(link(title, items.length, () => open()))
  }
  if (!rows.length) rows.push(toolsLink(plugin, context))
  return rows
}

function link(title, count, run) {
  return { title, value: String(count), actions: [{ title: "View", run }] }
}

function capability(item, key) {
  const name = key === "panes" ? item?.title : item?.name
  const title = visible(name, 180) || "Name unavailable"
  const row = { title }
  const detail = visible(item?.description, 512)
  if (detail && key !== "panes") row.detail = detail
  if (key === "tools" && item?.app === true) row.value = "App"
  return row
}

function toolsLink(plugin, context) {
  const count = Number.isSafeInteger(plugin.toolCount) ? plugin.toolCount : 0
  if (!plugin.builtin) {
    return {
      title: "Tools",
      value: String(count),
      detail:
        "This plugin doesn’t include a tool list. Live discovery would start or contact the plugin."
    }
  }

  async function open() {
    const tools = await context.get("mcps/" + pathId(plugin.id) + "/tools")
    if (!Array.isArray(tools)) throw new Error("Tools unavailable.")
    const rows = tools
      .filter((tool) => tool?.serverId === plugin.id && tool.serverName === plugin.identity.name)
      .map((tool) =>
        capability({ name: tool.title || tool.name, description: tool.description }, "tools")
      )
    if (!rows.length) rows.push({ title: "No tools available." })
    const show = (offset) =>
      listPage("Tools", [{ title: plugin.title, rows }], offset, show, context.reopen)
    return show(0)
  }

  return link("Tools", count, () => readPage("Tools", context, open))
}

function accountLink(plugin, context) {
  const collection = accounts(plugin)
  if (plugin.identity.catalogId !== "dev.codevisor/github")
    return collectionLink(collection, context)

  const { title } = collection
  if (!context.interactive)
    return {
      title,
      detail: "Checking installations may connect to GitHub and is unavailable in read-only mode."
    }
  if (!plugin.canEdit || !plugin.bundled || plugin.builtin)
    return { title, detail: "GitHub account discovery is unavailable for this plugin." }

  async function open() {
    const groups = await loadItems({ ...collection, project: githubAccountGroup }, context.get)
    if (!groups.length) groups.push({ title, rows: [{ title: collection.empty }] })
    const show = (offset) => listPage(title, groups, offset, show, context.reopen)
    return show(0)
  }

  return {
    title,
    detail: "Viewing accounts may connect to GitHub to check repository access.",
    actions: [{ title: "View", run: () => readPage(title, context, open) }]
  }
}

function githubAccountGroup(account) {
  if (account.method !== "oauth2") throw new Error("Account unavailable.")
  const title = githubAccountTitle(account)
  if (account.status === "reauthorize") return { title, rows: [{ title: "Sign in again" }] }
  if (account.status !== "ok") throw new Error("Account unavailable.")
  const rows = githubInstallations(account.githubInstallations)
  return { title, rows: rows ?? [{ title: "Repository access unavailable" }] }
}

function githubAccountTitle({ label, identity }) {
  const name = githubLabel(label)
  const login = githubLogin(identity)
  if (!name) return login || "GitHub account"
  if (!login || name.toLowerCase() === login.toLowerCase()) return name
  return name + " (" + login + ")"
}

function githubLabel(value) {
  if (!plainText(value, 120) || /\bops[_-]/i.test(value)) return ""
  return visible(value, 120)
}

function githubLogin(value) {
  if (typeof value !== "string" || !/^[a-z\d][a-z\d_-]{0,38}$/i.test(value)) return ""
  if (/(?:^|[-_])(?:ops[_-]|gh[pousr]_|github_pat_)/i.test(value)) return ""
  return visible(value, 39)
}

function githubInstallations(items) {
  if (!Array.isArray(items)) return undefined
  if (!items.length) return [{ title: "No GitHub installations" }]

  const rows = []
  const ids = new Set()
  for (const item of items) {
    if (!pathId(item?.id) || ids.has(item.id)) return undefined
    ids.add(item.id)
    const title = githubLogin(item.login)
    if (!title || !["user", "organization"].includes(item.kind)) return undefined
    if (typeof item.suspended !== "boolean") return undefined
    if (!["all", "selected"].includes(item.repositorySelection)) return undefined
    const scope = item.repositorySelection === "all" ? "All repositories" : "Selected repositories"
    rows.push({ title, value: item.suspended ? "Suspended" : scope })
  }
  return rows
}

function accounts(plugin) {
  const path = "plugins/" + pathId(plugin.id) + "/accounts"
  return {
    title: "Accounts",
    path,
    empty: "No accounts connected.",
    read: (reply) => reply.accounts,
    owns: (account) => account.plugin === plugin.identity.catalogId,
    project: accountSnapshot,
    describe: (account) => {
      const label = visible(account.label, 120)
      const name = label || "Account added " + addedAt(account.createdAt)
      const detail = account.status === "reauthorize" ? "Needs sign-in" : "Connected"
      const signOut = account.method === "oauth2"
      const action = signOut ? "Sign Out" : "Remove Account"
      const prompt = signOut ? "Sign out of " : "Remove "
      return {
        row: { title: name, detail },
        action,
        confirm:
          prompt +
          name +
          " for " +
          plugin.title +
          "? This may interrupt its automations on synced machines.",
        supported:
          ["fields", "oauth2"].includes(account.method) &&
          ["ok", "reauthorize"].includes(account.status)
      }
    }
  }
}

function accountSnapshot({ id, plugin, label, identity, method, status, createdAt }) {
  return { id, plugin, label, identity, method, status, createdAt }
}

function addedAt(value) {
  return new Date(value).toISOString().slice(0, 19).replace("T", " ") + " UTC"
}

function automations(plugin) {
  return {
    title: "Automations",
    path: subscriptions,
    empty: "No automations.",
    read: (reply) => reply.subscriptions,
    owns: (subscription) => subscription.plugin === plugin.id,
    project: (subscription) => structuredClone(subscription),
    describe: (subscription) => {
      const title = visible(subscription.note, 180) || visible(subscription.explained, 180)
      const fallback = visible(subscription.eventTitle, 180) || "Automation"
      const detail = visible(subscription.explained, 512)
      const row = { title: title || fallback, value: "Active" }
      if (subscription.once) row.value = "One time"
      if (subscription.pausedReason) row.value = "Paused"
      if (detail && detail !== title) row.detail = detail
      return {
        row,
        action: "Remove",
        confirm:
          "Remove “" +
          row.title +
          "” from " +
          plugin.title +
          "? Its chat will stop receiving this automation.",
        supported: Boolean(title && subscription.event && subscription.sessionId)
      }
    }
  }
}

function collectionLink(collection, context) {
  const { title } = collection
  const open = (offset = 0) =>
    readPage(title, context, async () => {
      const items = await loadItems(collection, context.get)
      const labels = items.map(collection.describe)
      const counts = new Map()
      for (const { row } of labels) counts.set(row.title, (counts.get(row.title) ?? 0) + 1)
      const rows = labels.map((label, index) => {
        const item = items[index]
        const { row } = label
        if (!context.interactive || !label.supported) return row
        if (counts.get(row.title) !== 1)
          return { ...row, detail: "Multiple matches. Manage this in the Mac app." }
        const remove = (send) => removeItem(collection, item, context.get, send)
        row.actions = [
          {
            title: label.action,
            confirm: label.confirm,
            destructive: true,
            change: () => context.change(remove, () => open(offset))
          }
        ]
        return row
      })
      if (!rows.length) rows.push({ title: collection.empty })
      return listPage(title, [{ title, rows }], offset, open, context.reopen)
    })
  return { title, actions: [{ title: "View", run: () => open() }] }
}

async function loadItems(collection, get) {
  const items = collection.read(await get(collection.path))
  if (!Array.isArray(items)) throw new Error("List unavailable.")
  const ids = new Set()
  const owned = []
  for (const item of items) {
    if (!pathId(item?.id) || ids.has(item.id)) throw new Error("List unavailable.")
    ids.add(item.id)
    if (!collection.owns(item)) continue
    if (!timestamp(item.createdAt)) throw new Error("List unavailable.")
    owned.push(collection.project(item))
  }
  return owned
}

async function removeItem(collection, item, get, send) {
  const items = await loadItems(collection, get)
  const { title } = collection.describe(item).row
  const matches = items.filter((entry) => collection.describe(entry).row.title === title)
  if (matches.length !== 1 || !isDeepStrictEqual(matches[0], item))
    throw new Error("This item changed.")
  const result = await send("DELETE", collection.path + "/" + pathId(item.id), undefined, 200)
  if (result?.removed !== true) throw new Error("Removal wasn’t confirmed.")
}

async function readPage(title, context, load) {
  try {
    await context.verify()
    return await load()
  } catch {
    return {
      title,
      groups: [],
      back: context.reopen,
      note: "Couldn’t load this list. Go back to check the plugin and try again."
    }
  }
}
