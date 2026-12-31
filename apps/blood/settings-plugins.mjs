import { isDeepStrictEqual } from "node:util"

import { disabledNames } from "./plugin-overlays.mjs"
import { validSetupTarget } from "./plugin-setup-cards.mjs"
import { timestamp } from "./records.mjs"
import { customPlugin } from "./settings-custom-plugins.mjs"
import { customDefinition, editPlugin } from "./settings-edit-plugin.mjs"
import { pluginAccountSetup } from "./settings-plugin-accounts.mjs"
import { pluginCatalog } from "./settings-plugin-catalog.mjs"
import { listPage, pathId, pluginLists, visible } from "./settings-plugin-details.mjs"
import { pluginConnection } from "./settings-plugin-install.mjs"
import { httpOrigin, pluginSignIn } from "./settings-plugin-sign-in.mjs"

const builtIns = new Map([
  ["browser", "browserUse"],
  ["computer", "computerUse"],
  ["codevisor", "codevisor"]
])
const states = new Map([
  ["connected", "Connected"],
  ["disconnected", "Ready"],
  ["connecting", "Connecting…"],
  ["needsAuthorization", "Needs sign-in"],
  ["expired", "Needs sign-in"],
  ["needsSetup", "Setup required"],
  ["unavailable", "Unavailable"],
  ["error", "Needs attention"]
])
const order = new Intl.Collator("en", { numeric: true, sensitivity: "base" })
const stale = "The plugin changed. Reopen its details and try again."

export async function pluginsPanel({
  get,
  write,
  info,
  refresh,
  blockedPublishers,
  consent,
  signInPort,
  secureFields,
  connected,
  connectedComputer,
  machineName = "This Mac",
  setup
}) {
  const { id, machineId, version, kind } = info
  const local = () =>
    (kind === "local" || (connectedComputer && kind === "remote")) &&
    info.kind === kind &&
    info.id === id &&
    info.machineId === machineId &&
    info.version === version
  const interactive = typeof write === "function"
  let saving = false

  async function inventory() {
    if (!local()) throw new Error(stale)
    const [servers, overlays] = await Promise.all([get("mcps"), optional(get, "sync/mcp-overlays")])
    if (!local() || !Array.isArray(servers)) throw new Error(stale)
    return installed(servers, disabledNames(overlays, info.id))
  }

  const browse = (back, target) =>
    pluginCatalog(
      {
        get,
        local,
        blockedPublishers,
        inventory,
        status,
        details,
        consent,
        secureFields,
        write: interactive ? send : undefined,
        interactive,
        back
      },
      target
    )

  async function home(offset = 0) {
    const hosts = connected?.()
    const remote = hosts?.length
      ? [
          {
            title: "Connected Computers",
            note: "Viewing plugins checks their status and may contact providers.",
            rows: hosts
          }
        ]
      : []
    try {
      const { plugins, incomplete } = await inventory()
      const back = () => home(offset)
      const group = (title, entries, empty) => {
        const rows = entries.map((plugin) => ({
          title: plugin.title,
          detail: status(plugin),
          actions: [{ title: "Details", run: () => details(plugin, back) }]
        }))
        return { title, rows: rows.length ? rows : [{ title: empty }] }
      }
      const groups = [
        group(
          remote.length ? "Built-in Tools on This Mac" : "Built-in Tools",
          plugins.filter((p) => p.builtin),
          "No built-in tools available."
        ),
        group(
          remote.length ? "Plugins on This Mac" : "Plugins",
          plugins.filter((p) => !p.builtin),
          "No plugins added yet."
        )
      ]
      const page = listPage("Plugins", [...remote, ...groups], offset, home)
      page.actions ??= []
      page.actions.push({ title: "Browse Plugins", run: () => browse(back) })
      if (interactive && secureFields === true && typeof consent?.recordCustom === "function")
        page.actions.push({
          title: "Add MCP…",
          run: () =>
            customPlugin({
              local,
              inventory,
              consent,
              blockedPublishers,
              details,
              write: send,
              back
            })
        })
      page.actions.push({ title: "Refresh", run: back })
      if (incomplete) page.note = "Some plugins couldn’t be identified safely."
      return page
    } catch {
      const page = unavailable("Plugins", () => home(offset))
      if (remote.length) page.groups = remote
      return page
    }
  }

  async function current(target, checkCatalog) {
    checkCatalog?.()
    const { plugins, eventsLocal, byCatalogId } = await inventory()
    const plugin = plugins.find((item) => item.id === target.id)
    if (!isDeepStrictEqual(plugin?.identity, target.identity)) throw new Error(stale)
    if (checkCatalog && byCatalogId.get(target.identity.catalogId) !== plugin)
      throw new Error(stale)
    if (plugin.hiddenHere === undefined) plugin.hiddenHere = await localOverride(plugin, get, id)
    const [scope, browser] = await Promise.all([
      availabilityScope(plugin, get, info),
      browserState(plugin, get)
    ])
    if (!local()) throw new Error(stale)
    checkCatalog?.()
    return { ...plugin, scope, browser, eventsLocal }
  }

  async function details(target, back, checkCatalog) {
    const reopen = () => details(target, back, checkCatalog)
    try {
      const plugin = await current(target, checkCatalog)
      const verifyCurrent = () => verify(plugin, checkCatalog)
      const change = (operation, next = reopen) => commit(verifyCurrent, operation, next)
      const actions = { change, interactive, back, reopen, get, verify: verifyCurrent }
      const groups = [machineGroup(plugin, actions, machineName)]
      const connection = {
        local,
        inventory,
        blockedPublishers,
        write: interactive ? send : undefined
      }
      const login = pluginSignIn({ ...connection, port: signInPort }, plugin, actions)
      const edit = editPlugin({ ...connection, secureFields, consent }, plugin, actions)
      if (plugin.kind === "browserUse") groups.push(browserGroup(plugin.browser))
      if (!plugin.builtin) groups.push(connectionGroup(plugin, actions))
      groups.push(...pluginLists(plugin, actions))
      const add = pluginAccountSetup({ get, ...connection, secureFields }, plugin, reopen)
      return {
        title: plugin.title,
        groups,
        back,
        actions: [
          ...(add ? [add] : []),
          ...(login ? [login] : []),
          ...(edit ? [edit] : []),
          ...removal(plugin, actions),
          { title: "Refresh", run: reopen }
        ],
        ...(!interactive && { note: "Plugin settings are read-only." })
      }
    } catch {
      return unavailable(checkCatalog ? "Plugin" : target.title, reopen, back)
    }
  }

  async function commit(verifyCurrent, operation, next) {
    if (saving) throw new Error("A plugin change is already in progress.")
    saving = true
    try {
      await verifyCurrent()
      await persist(operation)
    } finally {
      saving = false
    }
    return next()
  }

  async function persist(operation) {
    try {
      await operation(send)
    } catch {
      throw new Error(
        "Couldn’t apply the change. Reload the plugin and check its current settings."
      )
    }
  }

  async function send(method, path, body, expectedStatus) {
    if (!local()) throw new Error(stale)
    const result = await write(method, path, body, expectedStatus)
    refresh()
    return result
  }

  async function verify(plugin, checkCatalog) {
    try {
      const latest = await current(plugin, checkCatalog)
      if (isDeepStrictEqual(latest, plugin)) return
    } catch {
      throw new Error("Couldn’t verify the plugin. Reload its settings and try again.")
    }
    throw new Error(stale)
  }

  if (setup !== undefined) {
    if (!interactive || !local() || !validSetupTarget(setup, id)) throw new Error(stale)
    return browse(() => home(), setup)
  }
  return home()
}

function unavailable(title, run, back) {
  return {
    title,
    groups: [],
    note: "Couldn’t load these settings. The plugin may have changed or the server may be unavailable.",
    actions: [{ title: "Retry", run }],
    back
  }
}

async function optional(get, path) {
  try {
    return await get(path)
  } catch {
    return undefined
  }
}

async function localOverride(plugin, get, serverId) {
  const reply = await optional(get, "mcps/" + pathId(plugin.id) + "/machine-state")
  if (!reply) return undefined
  const { server, machineId, disabledHere, enabled } = reply
  if (machineId !== serverId || typeof disabledHere !== "boolean") throw new Error(stale)
  if (!validServer(server) || enabled !== (server.enabled && !disabledHere)) throw new Error(stale)
  const snapshotHere = snapshot(server, visible(server.name, 120))
  if (!isDeepStrictEqual(plugin, snapshotHere)) throw new Error(stale)
  return disabledHere
}

function installed(servers, disabled) {
  const ids = new Map()
  const names = new Map()
  const catalogCounts = new Map()
  const candidates = []
  let eventsLocal = true
  for (const server of servers) {
    ids.set(server?.id, (ids.get(server?.id) ?? 0) + 1)
    const catalogId = server?.catalogId
    if (typeof catalogId === "string")
      catalogCounts.set(catalogId, (catalogCounts.get(catalogId) ?? 0) + 1)
    const title = visible(server?.name, 120)
    const key = title.toLowerCase()
    names.set(key, (names.get(key) ?? 0) + 1)
    if (server?.enabled && server.capabilities?.events?.length && !isBundled(server))
      eventsLocal = false
    if (title && validServer(server)) candidates.push(snapshot(server, title, disabled))
  }

  const unique = (plugin) => ids.get(plugin.id) === 1 && names.get(plugin.title.toLowerCase()) === 1
  const plugins = candidates.filter(unique).toSorted((a, b) => order.compare(a.title, b.title))
  const byCatalogId = new Map()
  for (const id of catalogCounts.keys()) byCatalogId.set(id, null)
  for (const plugin of plugins) {
    const id = plugin.identity.catalogId
    if (!plugin.builtin && catalogCounts.get(id) === 1) byCatalogId.set(id, plugin)
  }
  return { plugins, byCatalogId, eventsLocal, incomplete: plugins.length !== servers.length }
}

function validServer(server) {
  if (!pathId(server?.id) || !states.has(server.connectionState)) return false
  if (server.catalogId !== undefined && typeof server.catalogId !== "string") return false
  if (!timestamp(server.createdAt) || !timestamp(server.updatedAt)) return false
  if (!["http", "stdio"].includes(server.transport) || typeof server.enabled !== "boolean")
    return false
  if (!["oauth", "none", "bearer"].includes(server.authType)) return false
  if (builtIns.has(server.id))
    return builtIns.get(server.id) === server.kind && server.transport === "stdio"
  return server.kind === "managed"
}

function isBundled(server) {
  return (
    Boolean(server.catalogId) &&
    server.transport === "stdio" &&
    server.command === "codevisor-plugin"
  )
}

function snapshot(server, title, disabled) {
  const { id, name, kind, createdAt, catalogId, updatedAt, transport, connectionState, enabled } =
    server
  const builtin = builtIns.has(id)
  return {
    id,
    title,
    kind,
    builtin,
    bundled: isBundled(server),
    identity: { id, name, kind, createdAt, catalogId },
    connection: pluginConnection(server),
    definition: customDefinition(server),
    origin: httpOrigin(server),
    updatedAt,
    transport,
    connectionState,
    enabled,
    hiddenHere: disabled?.has(name),
    canEdit: server.canEdit === true,
    canRemove: server.canRemove === true,
    oauth: server.authType === "oauth",
    catalogVersion: visible(server.catalogVersion, 64),
    capabilities: structuredClone(server.capabilities),
    toolCount: server.toolCount
  }
}

async function availabilityScope(plugin, get, info) {
  if (plugin.kind === "codevisor") return "fixed"
  if (plugin.hiddenHere === undefined) return "unknown"
  if (plugin.hiddenHere) return "machine"
  if (plugin.builtin) return "server"
  const { machines } = (await optional(get, "machines")) ?? {}
  if (!Array.isArray(machines)) return "machine"
  const hosts = machines.filter((machine) => !machine?.ephemeral)
  if (hosts.length === 1 && hosts[0]?.isCurrent === true && hosts[0].id === info.id) return "server"
  return "machine"
}

async function browserState(plugin, get) {
  if (plugin.kind !== "browserUse") return undefined
  const config = await optional(get, "browser-use")
  if (!config || typeof config.managedAvailable !== "boolean") return undefined
  const { managedAvailable, chromeAvailable, chromeConnected } = config
  return { managedAvailable, chromeAvailable, chromeConnected }
}

function status(plugin) {
  if (plugin.kind === "codevisor") return "Always on"
  if (!plugin.enabled || plugin.hiddenHere) return "Off"
  if (plugin.hiddenHere === undefined) return "Local availability unknown"
  return states.get(plugin.connectionState)
}

function machineGroup(plugin, { interactive, change }, machineName) {
  const row = { title: machineName, value: status(plugin) }
  const group = { title: "Machines", rows: [row] }
  const enabled = plugin.enabled && !plugin.hiddenHere
  const reason = lockedReason(plugin, enabled)
  if (reason) group.note = reason
  if (!interactive || reason || plugin.scope === "fixed") return group

  const action = toggle(plugin, !enabled, change, machineName)
  return {
    ...group,
    rows: [{ title: row.title, detail: row.value, checked: enabled, actions: [action] }]
  }
}

function lockedReason(plugin, enabled) {
  if (plugin.scope === "unknown") return "Couldn’t verify availability on this computer."
  if (!plugin.builtin && !plugin.canEdit) return "Codevisor manages availability for this plugin."
  if (enabled) return undefined
  if (plugin.kind === "computerUse")
    return "Use the native Mac app to verify Accessibility and Screen Recording permissions and enable Computer Use."
  if (plugin.kind === "browserUse" && !plugin.browser?.managedAvailable)
    return "Set up the managed browser in the Mac app before enabling Browser Use."
  return undefined
}

function toggle(plugin, enabled, change, machineName) {
  const title = enabled ? "Enable" : "Disable"
  const here = plugin.scope === "machine"
  const path = "mcps/" + pathId(plugin.id) + (here ? "/machine-state" : "")
  let confirm =
    title +
    " " +
    plugin.title +
    (machineName === "This Mac" ? " on this Mac?" : " on this machine?")
  if (enabled && !plugin.builtin) confirm += startupWarning(plugin)
  if (enabled && here && !plugin.enabled && !plugin.builtin)
    confirm += " This can also enable it on other synced machines."
  if (enabled && plugin.kind === "browserUse")
    confirm += " Agents will be able to control the browser."
  return {
    title,
    confirm,
    change: () => change((send) => send(here ? "PUT" : "PATCH", path, { enabled }, 200))
  }
}

function startupWarning(plugin) {
  if (plugin.bundled) return " This may start the bundled plugin."
  if (plugin.transport === "http") return " This may connect to the plugin’s service."
  return " This may run the configured command and install packages. Continue only if you trust this plugin."
}

function browserGroup(browser) {
  if (!browser) return { title: "Browser Use", rows: [{ title: "Browser status unavailable" }] }
  let extension = "Not connected"
  if (!browser.chromeAvailable) extension = "Chrome unavailable"
  if (browser.chromeConnected) extension = "Connected"
  return {
    title: "Browser Use",
    rows: [
      { title: "Managed browser", value: browser.managedAvailable ? "Available" : "Unavailable" },
      { title: "Chrome extension", value: extension }
    ]
  }
}

function connectionGroup(plugin, { change, interactive }) {
  const rows = [
    { title: "Transport", value: plugin.transport === "http" ? "HTTP" : "Local command" }
  ]
  if (plugin.bundled) rows[0] = { title: "Source", value: "Bundled plugin" }
  if (plugin.catalogVersion) rows.push({ title: "Version", value: plugin.catalogVersion })
  const connected =
    plugin.enabled && plugin.hiddenHere === false && plugin.connectionState === "connected"
  if (plugin.transport === "http" && plugin.oauth && connected) {
    const row = { title: "Signed in" }
    const path = "mcps/" + pathId(plugin.id) + "/oauth-disconnect"
    if (interactive) {
      row.actions = [
        {
          title: "Sign Out",
          destructive: true,
          confirm: "Sign out of " + plugin.title + "? This can affect other synced machines.",
          change: () => change((send) => send("POST", path, undefined, 200))
        }
      ]
    }
    rows.push(row)
  }
  return { title: "Plugin", rows }
}

function removal(plugin, { change, interactive, back }) {
  if (!interactive || plugin.builtin || !plugin.canRemove) return []
  const path = "mcps/" + pathId(plugin.id)
  return [
    {
      title: "Remove Plugin",
      destructive: true,
      confirm:
        "Remove " +
        plugin.title +
        " from every synced machine? Its automations will also be removed.",
      change: () => change((send) => send("DELETE", path, undefined, 204), back)
    }
  ]
}
