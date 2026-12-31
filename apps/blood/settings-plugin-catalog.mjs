import { createHash } from "node:crypto"

import { listPage, visible } from "./settings-plugin-details.mjs"
import { catalogInstallation } from "./settings-plugin-install.mjs"

const catalog = "plugins/catalog"
const searchPrefix = catalog + "?query="
const title = "Browse Plugins"
const pageSize = 20
const queryLimit = 160
const privateText =
  /\S@\S|-----BEGIN\b|(?:pass(?:wd|phrase)|credential|cookie|(?:access|private|auth|ssh|signing)[ _-]?key)["']?\s*[:=]|\b(?:sk_|rk_live_|whsec_)[\w-]+|\b[\da-f]{32,}\b/i
const sources = new Map([
  ["first-party", "First-party"],
  ["popular", "Popular"]
])
const oauthLabels = new Map([
  ["none", "No OAuth detected"],
  ["optional", "Optional"],
  ["required", "Required"]
])
const capabilityTypes = [
  ["tools", "Tools"],
  ["skills", "Skills"],
  ["events", "Events"],
  ["panes", "Panes"]
]

export function catalogReadKind(path) {
  if (typeof path !== "string" || path.length > 8192) return undefined
  if (path === catalog) return "catalog"
  try {
    if (path.startsWith(searchPrefix)) {
      const query = searchText(decodeURIComponent(path.slice(searchPrefix.length)))
      if (query && searchPath(query) === path) return "catalog"
      return undefined
    }
    if (!path.startsWith(catalog + "/")) return undefined
    const id = decodeURIComponent(path.split("/")[2])
    if (!publisherOf(id)) return undefined
    if (path === entryPath(id)) return "catalog"
    if (path === entryPath(id) + "/sign-in") return "sign-in"
    return undefined
  } catch {
    return undefined
  }
}

export function pluginCatalog(context, target) {
  const { get, inventory, status, details, interactive, back } = context

  function policy(entry) {
    if (!context.local()) throw new Error()
    const publishers = context.blockedPublishers()
    if (!Array.isArray(publishers) || !publishers.every(validPublisher)) throw new Error()
    const blocked = new Set(publishers.map((name) => name.toLowerCase()))
    if (entry && blocked.has(entry.publisher)) throw new Error()
    return blocked
  }

  async function browse(query = "", offset = 0) {
    const retry = () => browse(query, offset)
    try {
      policy()
    } catch {
      return failure(back, retry, "Couldn’t verify your blocked publishers.")
    }
    try {
      const result = await get(searchPath(query))
      const entries = summaries(result.entries)
      return results(entries, query, offset)
    } catch {
      return failure(back, retry, "Couldn’t load the plugin catalog.")
    }
  }

  async function results(entries, query, offset) {
    try {
      policy()
      const { byCatalogId } = await inventory()
      const blocked = policy()
      const listed = entries.filter((item) => !blocked.has(item.publisher))
      const start = Math.min(
        offset,
        Math.max(0, Math.ceil(listed.length / pageSize) - 1) * pageSize
      )
      const show = (index) => results(entries, query, index)
      const parent = () => show(start)
      const rows = listed.slice(start, start + pageSize).map((entry) => {
        const plugin = byCatalogId.get(entry.id)
        const actions = openActions(entry, plugin, parent)
        actions.push({ title: "Details", run: () => inspect(entry, parent) })
        return {
          title: entry.name,
          detail: entry.publisher + " · " + entry.source,
          value: installation(plugin, status),
          actions
        }
      })
      const more = start + rows.length < listed.length
      const actions = [searchAction(parent)]
      if (query) actions.push({ title: "Clear", run: () => browse() })
      if (more) actions.push({ title: "More", run: () => show(start + pageSize) })
      actions.push({ title: "Refresh", run: () => browse(query, start) })
      return {
        title,
        groups: [resultGroup(rows, query, start, listed.length)],
        actions,
        fields: searchFields(query),
        back: start ? () => show(start - pageSize) : back,
        ...(!interactive && { note: "Plugin settings are read-only." })
      }
    } catch {
      return failure(
        back,
        () => browse(query, offset),
        "Couldn’t verify the catalog or installed plugins."
      )
    }
  }

  function searchAction(parent) {
    return {
      title: "Search",
      run: ({ query }) => {
        const text = searchText(query)
        if (text !== undefined) return browse(text)
        return {
          title,
          groups: [],
          note: "Enter a short plugin name or publisher without credentials or links.",
          fields: searchFields(""),
          actions: [searchAction(parent)],
          back: parent
        }
      }
    }
  }

  function openActions(entry, plugin, parent) {
    if (!plugin) return []
    const run = () => details(plugin, parent, () => policy(entry))
    return [{ title: "Open", run }]
  }

  async function inspect(entry, parent, check, initial) {
    const reload = () => inspect(entry, parent)
    try {
      policy(entry)
      const path = entryPath(entry.id)
      const item = initial ?? (await get(path))
      if (!sameEntry(entry, summary(item))) return changed(parent)
      const { byCatalogId } = await inventory()
      policy(entry)
      const plugin = byCatalogId.get(entry.id)
      const actions = openActions(entry, plugin, parent)
      const rows = information(entry, item, installation(plugin, status))
      const endpoint = remoteEndpoint(item)
      const canCheck = interactive && plugin === undefined && endpoint
      if (check && (!canCheck || endpoint !== check)) return changed(parent)
      if (canCheck) {
        const run = () => inspect(entry, parent, endpoint)
        const row = signInRow(entry, run)
        if (check) row.value = await signInStatus(get, path)
        rows.push(row)
      }
      policy(entry)
      const groups = [{ title: "Plugin", rows }]
      const capabilities = capabilityGroup(item.capabilities, entry, parent, reload)
      if (capabilities) groups.push(capabilities)
      if (plugin === undefined) {
        const setup = catalogInstallation(
          { ...context, check: () => policy(entry), path, parent, reload },
          item
        )
        if (setup) actions.push(setup)
        else groups.push(consentGroup())
      }
      actions.push({ title: "Refresh", run: reload })
      return {
        title: entry.name,
        groups,
        actions,
        back: parent,
        ...(!interactive && { note: "Plugin settings are read-only." })
      }
    } catch {
      return failure(
        parent,
        reload,
        "Couldn’t verify this plugin. Refresh the catalog and try again."
      )
    }
  }

  function capabilityGroup(digest, entry, parent, reload) {
    const rows = []
    for (const [key, label] of capabilityTypes) {
      const items = digest?.[key]
      if (!Array.isArray(items) || !items.length) continue
      const group = { title: entry.name, rows: items.map((item) => capability(key, item)) }
      const show = (offset) => {
        try {
          policy(entry)
          return listPage(label, [group], offset, show, reload)
        } catch {
          return changed(parent)
        }
      }
      const actions = [{ title: "View", run: () => show(0) }]
      rows.push({ title: label, value: String(items.length), actions })
    }
    if (rows.length) return { title: "Capabilities", rows }
    return undefined
  }

  async function openSetup() {
    try {
      const { server } = target
      const publisher = publisherOf(target.catalog)
      if (target.catalog && !publisher) return changed(back)
      const check = () => policy(publisher ? { publisher } : undefined)
      check()
      const { plugins, byCatalogId } = await inventory()
      check()
      const plugin = server
        ? plugins.find((entry) => entry.id === server)
        : byCatalogId.get(target.catalog)
      if (plugin) {
        if (
          plugin.builtin ||
          plugin.title !== target.title ||
          (plugin.identity.catalogId ?? "") !== target.catalog ||
          (target.catalog && byCatalogId.get(target.catalog) !== plugin)
        )
          return changed(back)
        return details(plugin, back, target.catalog ? check : undefined)
      }
      if (server || byCatalogId.has(target.catalog)) return changed(back)
      const item = await get(entryPath(target.catalog))
      check()
      const entry = summary(item)
      if (!entry || entry.id !== target.catalog || entry.name !== target.title) return changed(back)
      return inspect(entry, back, undefined, item)
    } catch {
      return failure(
        back,
        openSetup,
        "Couldn’t verify this plugin. Check your plugin settings and try again."
      )
    }
  }

  return target ? openSetup() : browse()
}

function searchFields(value) {
  return [{ key: "query", title: "Search plugins", value, placeholder: "Name or publisher" }]
}

function searchText(input) {
  if (typeof input !== "string") return undefined
  const query = input.trim()
  if (!query) return ""
  if (query.length > queryLimit || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(query)) return undefined
  if (!display(query.replaceAll("/", " "), queryLimit)) return undefined
  return query
}

function searchPath(query) {
  return query ? searchPrefix + encodeURIComponent(query) : catalog
}

function entryPath(id) {
  return catalog + "/" + encodeURIComponent(id)
}

function validPublisher(name) {
  return typeof name === "string" && /^[a-zA-Z0-9][a-zA-Z0-9.-]{0,199}$/.test(name)
}

function publisherOf(id) {
  if (typeof id !== "string" || id.length > 200) return undefined
  const [namespace, slug, extra] = id.split("/")
  if (!validPublisher(namespace) || !slug || extra !== undefined) return undefined
  if (slug === "." || slug === ".." || !/^[a-zA-Z0-9._-]+$/.test(slug)) return undefined
  if (!display(namespace, 200) || !display(slug, 200)) return undefined
  return namespace.toLowerCase()
}

function display(value, limit) {
  if (typeof value !== "string" || privateText.test(value.normalize("NFKC"))) return ""
  return visible(value, limit)
}

function summary(item) {
  const publisher = publisherOf(item?.id)
  const source = sources.get(item?.source ?? "first-party")
  const name = display(item?.name, 120)
  const version = display(item?.version, 64)
  if (!publisher || !source || !name || !version) return undefined
  return { id: item.id, publisher, source, name, version }
}

function summaries(items) {
  if (!Array.isArray(items)) throw new Error()
  const entries = new Map()
  for (const item of items) {
    if (!item || typeof item.id !== "string") continue
    if (entries.has(item.id)) entries.set(item.id, undefined)
    else entries.set(item.id, summary(item))
  }
  return [...entries.values()].filter(Boolean)
}

function sameEntry(entry, latest) {
  return (
    latest?.id === entry.id &&
    latest.source === entry.source &&
    latest.name === entry.name &&
    latest.version === entry.version
  )
}

function resultGroup(rows, query, start, count) {
  if (!count) {
    const message = query ? "No matching plugins" : "No plugins available"
    return { title, rows: [{ title: message }] }
  }
  return { title: "Plugins " + (start + 1) + "–" + (start + rows.length) + " of " + count, rows }
}

function installation(plugin, status) {
  if (plugin === undefined) return "Not installed"
  if (plugin === null) return "Installed · details unavailable"
  return "Installed · " + status(plugin)
}

function information(entry, item, state) {
  const rows = [
    { title: entry.name, detail: display(item.description, 1024) },
    { title: "Status", value: state },
    { title: "Publisher", value: entry.publisher },
    { title: "Source", value: entry.source },
    { title: "Version", value: entry.version }
  ]
  if ([4, 9, 13, 16, 18].includes(item.ageRating))
    rows.push({ title: "Declared age rating", value: item.ageRating + "+" })
  const kind = item.install?.kind
  if (kind === "bundled") rows.push({ title: "Installation", value: "Bundled plugin" })
  if (kind === "package") rows.push({ title: "Installation", value: "Local package" })
  if (kind === "remote") rows.push({ title: "Installation", value: "Remote HTTP" })
  const fields = item.install?.fields
  if (Array.isArray(fields) && fields.length)
    rows.push({ title: "Configuration fields", value: String(fields.length) })
  if (item.accounts) rows.push({ title: "Accounts", detail: "Manage accounts after installation." })
  return rows
}

function capability(key, item) {
  const pane = key === "panes"
  const name = pane ? item?.title : item?.name
  const row = { title: display(name, 180) || "Name unavailable" }
  const detail = display(item?.description, 512)
  if (detail && !pane) row.detail = detail
  if (key === "tools" && item?.app === true) row.value = "App"
  return row
}

function remoteEndpoint(item) {
  if (item.accounts || item.transport !== "http" || item.install?.kind !== "remote")
    return undefined
  const url = item.install.url
  if (item.url !== undefined && item.url !== url) return undefined
  if (typeof url !== "string" || !URL.canParse(url)) return undefined
  const target = new URL(url)
  if (
    target.protocol !== "https:" ||
    target.username ||
    target.password ||
    target.search ||
    target.hash
  )
    return undefined
  return createHash("sha256").update(url).digest("hex")
}

function signInRow(entry, run) {
  const confirm =
    "Allow the server to contact the external service for " +
    entry.name +
    " (" +
    entry.publisher +
    ") to check OAuth sign-in options?"
  return {
    title: "Sign-in",
    value: "Not checked",
    actions: [{ title: "Check Sign-In", confirm, run }]
  }
}

async function signInStatus(get, path) {
  try {
    const response = await get(path + "/sign-in")
    return oauthLabels.get(response?.oauth) ?? "Unknown"
  } catch {
    return "Unavailable"
  }
}

function consentGroup() {
  return {
    title: "Installation",
    rows: [
      {
        title: "Install in Codevisor for Mac",
        detail:
          "Open the main Codevisor app to review permissions and give consent before installation."
      }
    ],
    note: "Installing allows the plugin to access your computer and receive workspace details and anything you share across devices. Review the plugin terms before installing."
  }
}

function changed(back) {
  return { title, groups: [], back, note: "This plugin changed or is no longer available." }
}

function failure(back, run, note) {
  return { title, groups: [], back, note, actions: [{ title: "Retry", run }] }
}
