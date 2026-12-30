import { hash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { catalogConsent } from "./plugin-consent.mjs"
import { pluginInstallFields } from "./plugin-install-fields.mjs"
import { isMessageUuid } from "./quote-tags.mjs"
import { visible } from "./settings-plugin-details.mjs"

const changed = "This plugin changed. Reopen the catalog to review the latest version."

export function pluginConnection(server) {
  const endpoint =
    server.transport === "http"
      ? [
          typeof server.url === "string" && URL.canParse(server.url)
            ? new URL(server.url).href
            : null
        ]
      : [server.command, server.args]
  return hash("sha256", JSON.stringify([server.transport, server.authType, endpoint]))
}

export function catalogInstallation(context, entry) {
  if (!context.interactive || !context.consent || typeof context.write !== "function")
    return undefined
  const form = pluginInstallFields(entry, context.secureFields)
  if (!form) return undefined
  try {
    const item = structuredClone(entry)
    const { metadata } = catalogConsent(item)
    const install = installation(item)
    if (!install) return undefined
    return { title: "Add…", run: () => review({ context, item, metadata, install, form }) }
  } catch {
    return undefined
  }
}

function installation(item) {
  const { install } = item
  if (install.kind === "bundled") return "Bundled with Codevisor"
  if (install.kind === "remote") {
    const host = new URL(install.url).host
    if (host && visible(host, 200) === host) return "HTTPS · " + host
    return undefined
  }
  return "Local package · " + install.registryType
}

function note(back, detail) {
  return { title: "Add Plugin", groups: [], note: detail, back }
}

async function available({ context, item }) {
  context.check()
  const latest = await context.get(context.path)
  if (!isDeepStrictEqual(latest, item)) return false
  const { plugins, byCatalogId, incomplete } = await context.inventory()
  context.check()
  return (
    !incomplete &&
    !byCatalogId.has(item.id) &&
    !plugins.some((plugin) => plugin.title.toLowerCase() === item.name.toLowerCase())
  )
}

async function review(request) {
  const { context, item, metadata, form, install } = request
  const back = context.reload
  try {
    if (!(await available(request))) return note(back, changed)
  } catch {
    return note(back, changed)
  }
  const { name, version, publisher, capabilities } = metadata
  const notice =
    "By installing, you allow " +
    name +
    " to access your computer and receive workspace details and anything you share, across your devices. You agree to the Plugin Terms."
  const rows = [
    { title: "Publisher", value: publisher },
    { title: "Version", value: version },
    { title: "Connection", value: install }
  ]
  const counts = []
  for (const [key, title] of [
    ["tools", "Tools"],
    ["skills", "Skills"],
    ["events", "Events"],
    ["panes", "Panes"],
    ["ingress", "Incoming connections"]
  ]) {
    if (capabilities[key]) counts.push({ title, value: String(capabilities[key]) })
  }
  const groups = [{ title: name, rows }]
  if (counts.length) groups.push({ title: "Capabilities", rows: counts })
  groups.push({ title: "Plugin Access", note: notice, rows: [] })
  const confirm = "Install " + name + " " + version + " from " + publisher + "? " + notice
  let used = false
  async function change(inputs) {
    if (used) throw new Error(changed)
    used = true
    let values
    try {
      values = form.values(inputs)
    } catch {
      return note(back, "Check the configuration fields and add the plugin again.")
    }
    try {
      if (!(await available(request))) return note(back, changed)
    } catch {
      return note(back, changed)
    }
    try {
      if (!isMessageUuid(await context.consent.record(item))) throw new Error()
    } catch {
      return note(back, "Couldn’t save plugin consent on this Mac. No installation was requested.")
    }
    context.check()
    const result = await context.write("POST", context.path + "/install", { values }, 200)
    const { byCatalogId } = await context.inventory()
    context.check()
    const installed = byCatalogId.get(item.id)
    if (!matches(result, installed, item, values))
      throw new Error("Unconfirmed plugin installation")
    return context.details(installed, context.parent, context.check)
  }

  return {
    title: "Add " + name,
    groups,
    fields: form.fields,
    actions: [{ pluginTerms: true }, { title: "Install", confirm, change }],
    back
  }
}

function matches(server, plugin, item, values) {
  if (!server || !plugin || server.id !== plugin.id || !plugin.enabled || server.enabled !== true)
    return false
  if (
    server.catalogId !== item.id ||
    server.catalogVersion !== item.version ||
    server.name !== item.name
  )
    return false
  if (
    server.kind !== "managed" ||
    server.transport !== item.transport ||
    plugin.transport !== item.transport
  )
    return false
  if (
    server.createdAt !== plugin.identity.createdAt ||
    plugin.title !== item.name ||
    plugin.catalogVersion !== item.version
  )
    return false
  if (plugin.bundled !== (item.install.kind === "bundled")) return false
  if (plugin.connection !== pluginConnection(server)) return false
  if (item.transport === "http")
    return (
      typeof server.url === "string" &&
      URL.canParse(server.url) &&
      new URL(server.url).href === new URL(item.install.url).href
    )
  if (plugin.bundled)
    return server.command === "codevisor-plugin" && isDeepStrictEqual(server.args, [item.id])
  const args = item.install.args.flatMap((arg) => {
    const placeholder = /^\$\{(arg:\d+)\}$/.exec(arg)
    if (!placeholder) return [arg]
    return Object.hasOwn(values, placeholder[1]) ? [String(values[placeholder[1]])] : []
  })
  return server.command === item.install.command && isDeepStrictEqual(server.args, args)
}
