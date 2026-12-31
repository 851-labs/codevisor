import { isDeepStrictEqual } from "node:util"

import { validId } from "./records.mjs"
import { harnessAccounts } from "./settings-harness-accounts.mjs"
import { bundleDetails, catalog, harness, reports } from "./settings-harness-catalog.mjs"
import { harnessProviders } from "./settings-harness-providers.mjs"

const catalogPath = "harnesses?include=lifecycle"
const pageSize = 200
const phases = new Map([
  ["idle", "Idle"],
  ["installing", "Installing…"],
  ["updating", "Updating…"],
  ["pendingUpdate", "Waiting to update…"],
  ["uninstalling", "Removing…"],
  ["failed", "Operation failed"]
])
const failures = new Map([
  ["installing", "Installation failed"],
  ["updating", "Update failed"],
  ["uninstalling", "Removal failed"]
])

export async function harnessesPanel(
  { get, write, info, refresh, authAvailable, connectedComputer },
  target,
  selected
) {
  const { id, machineId, kind } = info ?? {}
  const interactive = typeof write === "function"
  let saving = false
  let revision = 0

  function verify() {
    const sameServer =
      (kind === "local" || (connectedComputer && kind === "remote")) &&
      info.kind === kind &&
      info.id === id &&
      info.machineId === machineId
    if (!validId(id) || !sameServer) throw new Error("This server changed. Reopen Settings.")
  }

  async function load() {
    verify()
    try {
      if (interactive) {
        const items = catalog(await get(catalogPath))
        verify()
        return items
      }
      return await reports(get, id)
    } catch {
      throw new Error("Couldn’t load harnesses on this machine. Try again.")
    }
  }

  function change(operation) {
    const expected = revision
    return async () => {
      if (expected !== revision) throw new Error("Refresh before making another change.")
      return save(operation)
    }
  }

  async function save(operation) {
    if (saving) throw new Error("A harness change is already in progress.")
    saving = true
    try {
      verify()
      return await operation()
    } finally {
      saving = false
    }
  }

  async function send(method, path, body, status = 200) {
    verify()
    try {
      return await write(method, path, body, status)
    } catch {
      throw new Error("Couldn’t confirm the change. Refresh the harness status before retrying.")
    } finally {
      revision++
      refresh()
    }
  }

  async function bundle(h) {
    if (!interactive || !h.supported || h.id !== "codex") return undefined
    try {
      const app = await get(base(h) + "/bundled-app")
      return bundleDetails(app)
    } catch {
      return undefined
    }
  }

  async function access(h, back) {
    verify()
    const active = verifyAccess(await load(), h)
    const context = {
      get,
      write,
      info,
      refresh,
      id: active.id,
      title: active.name,
      back,
      authAvailable,
      connectedComputer
    }
    if (h.id === "pi") return harnessProviders(context)
    if (!active.accounts) throw new Error("Accounts are unavailable on this machine.")

    let opening = true
    async function read(path) {
      if (!opening) return get(path)
      const data = await get(path)
      verify()
      if (path === catalogPath) verifyAccess(catalog(data), active)
      return data
    }

    try {
      return await harnessAccounts({
        ...context,
        get: read,
        providers: (input) => harnessProviders({ ...input, authAvailable, connectedComputer })
      })
    } finally {
      opening = false
    }
  }

  const client = { interactive, load, change, send, bundle, refresh, access }
  if (selected && interactive) {
    const entries = await load()
    const match = find(entries, selected)
    if (!isDeepStrictEqual(match, selected))
      throw new Error("The harness changed. Refresh Harnesses.")
    return details({ ...client, direct: true }, match, 0)
  }
  if (!interactive || target === undefined) return list(client, await load())
  try {
    return await openTarget(client, await load(), target)
  } catch {
    return {
      title: "Harnesses",
      note: "Couldn’t verify the harnesses on this machine. Refresh to try again.",
      actions: [refreshAction(client, async () => list(client, await load()))]
    }
  }
}

function verifyAccess(items, h) {
  const active = find(items, h)
  const same = active.path === h.path && active.version === h.version && active.launch === h.launch
  if (!checkable(active) || !same) throw new Error("The harness changed. Reopen Harnesses.")
  return active
}

function missingTarget(client, items) {
  return {
    ...list(client, items),
    note: "This harness is no longer available. Choose a harness on this machine."
  }
}

async function openTarget(client, items, target) {
  const h = items.find((item) => item.id === target)
  if (!h?.supported) return missingTarget(client, items)

  async function back(note) {
    const latest = await client.load()
    const current = latest.find((item) => item.id === h.id)
    if (!current?.supported || current.name !== h.name) return missingTarget(client, latest)
    return details(client, current, 0, note)
  }

  if (checkable(h) && h.id === "pi")
    return details(client, h, 0, "Choose Manage Providers to view Pi accounts on this machine.")
  if (!checkable(h) || !h.accounts)
    return details(
      client,
      h,
      0,
      "Accounts are unavailable on this machine. Refresh to check again."
    )

  try {
    return await client.access(h, () => back())
  } catch {
    return back("Couldn’t verify accounts on this machine. Refresh and try again.")
  }
}

function base(h) {
  return "harnesses/" + encodeURIComponent(h.id)
}

function operationLabel(h) {
  if (h.phase === "failed") return failures.get(h.failed) ?? "Operation failed"
  return phases.get(h.phase) ?? "Status unknown"
}

function statusLabel(h) {
  if (h.status) return h.status
  if (h.phase !== "idle") return operationLabel(h)
  if (h.installed === true && !h.wanted) return "Disabled"
  if (!h.ready) return "Unavailable"
  if (!h.wanted) return "Disabled"
  return h.enabled ? "Ready" : "Needs attention"
}

export function summary(h) {
  const parts = [statusLabel(h)]
  if (h.version) parts.push(h.version)
  if (checkable(h) && h.update?.available) parts.push("Update available")
  if (h.methods?.length) {
    if (parts[0] === "Unavailable") parts[0] = "Available to install"
    else parts.push("Install available")
  }
  return parts.join(" · ")
}

function list(client, items, start = 0) {
  const offset = start < items.length ? start : 0
  const open = async (index) => list(client, await client.load(), index)
  const groups = []
  for (const h of items.slice(offset, offset + pageSize)) {
    let title = "This machine"
    if (client.interactive) title = h.ready ? "Installed" : "Unavailable"
    if (groups.at(-1)?.title !== title) groups.push({ title, rows: [] })
    groups.at(-1).rows.push({
      title: h.name,
      detail: summary(h),
      actions: [{ title: "Details", run: () => details(client, h, offset) }]
    })
  }
  if (!items.length) groups.push({ title: "This machine", rows: [{ title: "No harnesses found" }] })

  const actions = [refreshAction(client, () => open(offset))]
  if (offset + pageSize < items.length)
    actions.push({ title: "More", run: () => open(offset + pageSize) })
  if (client.interactive) {
    const installed = items.filter(checkable)
    if (installed.length) actions.push(checkUpdates(client, installed, offset))
    actions.push({
      title: "Rescan",
      change: client.change(async () => {
        const result = await client.send("POST", "harnesses/rescan", {})
        return { ...list(client, catalog(result)), note: "Rescanned this machine." }
      })
    })
  }
  const page = { title: "Harnesses", groups, actions }
  if (offset) page.back = () => open(offset - pageSize)
  if (!client.interactive) page.note = "Read-only. Showing the latest reports for this machine."
  return page
}

function refreshAction(client, reload) {
  return {
    title: "Refresh",
    run: () => {
      client.refresh()
      return reload()
    }
  }
}

function checkable(h) {
  return h.mutable && h.ready && h.installed !== false
}

function checkUpdates(client, targets, offset, selected) {
  const harnessIds = targets.map((h) => h.id).toSorted()
  return {
    title: "Check for Updates",
    change: client.change(async () => {
      const result = await client.send("POST", "harnesses/check-updates", { harnessIds })
      const items = catalog(result)
      const note = "Checked for harness updates."
      if (selected) return details(client, find(items, selected), offset, note)
      return { ...list(client, items, offset), note }
    })
  }
}

function find(items, selected) {
  const current = items.find((h) => h.id === selected.id)
  if (!current || current.name !== selected.name)
    throw new Error("The harness list changed. Reopen Harnesses.")
  return current
}

async function details(client, h, offset, note) {
  const back = async () => list(client, await client.load(), offset)
  const reload = async () => details(client, find(await client.load(), h), offset)
  const actions = [refreshAction(client, reload)]
  const currentVersion = h.version ?? h.update?.installed ?? "Unknown"
  const rows = [
    { title: "Status", value: statusLabel(h) },
    { title: "Version", value: currentVersion }
  ]
  const groups = [{ title: "This machine", rows }]
  const page = { title: h.name, back: client.direct ? undefined : back, groups, actions }
  if (note) page.note = note
  if (!client.interactive) {
    rows.push({ title: "Enabled", value: h.wanted ? "Yes" : "No" })
    return page
  }

  const change = (request) => client.change(() => apply(client, h, offset, request))
  rows.push(...lifecycleRows(h))
  if (checkable(h) && (h.id === "pi" || h.accounts)) {
    const title = { pi: "Providers", opencode: "Profiles" }[h.id] ?? "Accounts"
    rows.push({
      title,
      actions: [{ title: "Manage " + title, run: () => client.access(h, reload) }]
    })
  }
  groups.push(preferences(h, change))
  if (!h.ready && h.mutable) groups.push(installation(h, change))
  if (checkable(h)) actions.push(checkUpdates(client, [h], offset, h))
  if (h.ready && h.update) groups.push(updates(h, change))
  const app = await client.bundle(h)
  if (app) groups.push(bundledApp(h, app, change))
  return page
}

function lifecycleRows(h) {
  const rows = [{ title: "Operation", value: operationLabel(h) }]
  if (h.via) rows.push({ title: "Method", value: h.via })
  if (h.target) rows.push({ title: "Target version", value: h.target })
  return rows
}

function preferences(h, change) {
  const row = { title: "Enabled", value: h.wanted ? "Yes" : "No" }
  const group = { title: "Preferences", rows: [row] }
  if (!h.ready && h.installed !== true) group.rows = [{ title: "Not added to synced settings" }]
  if (!h.mutable) return group
  if (!h.ready && (h.installed !== true || !h.wanted)) {
    group.note = "Install this harness to use it on this machine."
    return group
  }
  group.note = "Preferences apply to machines using synced settings."
  if (h.wanted && h.installed !== true) {
    row.actions = [
      {
        title: "Add to Settings",
        confirm: "Add " + h.name + " to synced settings? This can install it on other machines.",
        change: change({ enabled: true })
      }
    ]
    return group
  }
  const title = h.wanted ? "Disable" : "Enable"
  const action = { title, change: change({ enabled: !h.wanted }) }
  if (h.wanted) action.confirm = "Disable " + h.name + " on machines using synced settings?"
  else action.confirm = "Enable " + h.name + "? Machines using synced settings may install it."
  group.rows = [{ title: "Enabled", checked: h.wanted, actions: [action] }]
  return group
}

function installation(h, change) {
  const rows = h.methods.map((method) => ({
    title: method.title,
    value: method.recommended ? "Recommended" : "",
    actions: [
      {
        title: h.failed === "installing" ? "Try Again" : "Install",
        confirm:
          "Install " +
          h.name +
          " using " +
          method.title +
          " on this machine? This runs the installer and enables installation on machines using synced settings.",
        change: change({ methodId: method.id })
      }
    ]
  }))
  if (!rows.length) {
    rows.push({
      title: "No supported installer available",
      detail: "Rescan after installing separately."
    })
  }
  return { title: "Installation", rows }
}

function updates(h, change) {
  const { available, latest, installed, origin, checked, major } = h.update
  const row = { title: "Latest version", value: latest ?? "Unknown" }
  if (available) row.title = "Update available"
  else if (latest && installed) row.title = "Up to date"
  const rows = [row]
  if (origin) rows.push({ title: "Installed via", value: origin })
  if (checked) rows.push({ title: "Last checked", value: checked })
  const sameVersion = !installed || !h.version || installed === h.version
  const binary = typeof h.path === "string" && h.path.length > 0 && !h.path.includes(".app/")
  const canUpdate =
    checkable(h) && binary && origin !== "Desktop app" && sameVersion && available && latest
  if (canUpdate) {
    const warning = major ? "This is a major update. " : ""
    row.actions = [
      {
        title: "Update",
        confirm:
          warning +
          "Update " +
          h.name +
          " to " +
          latest +
          "? Active chats may pause during the update.",
        change: change({ update: true })
      }
    ]
  }
  if (!sameVersion && origin !== "Desktop app")
    row.detail = "Check for updates to refresh this version."
  return { title: "Updates", rows }
}

function bundledApp(h, app, change) {
  const rows = [{ title: app.name, value: app.installed ?? "Version unknown" }]
  if (app.available && app.installed && app.latest && h.mutable) {
    rows[0].actions = [
      {
        title: "Update App",
        confirm:
          "Replace " +
          app.name +
          " with version " +
          app.latest +
          " from its update feed? The new version takes effect on next launch.",
        change: change({ app })
      }
    ]
  }
  if (app.latest) rows.push({ title: "Latest version", value: app.latest })
  return { title: "Bundled app", rows }
}

async function apply(client, h, offset, request) {
  const current = find(await client.load(), h)
  if (!isDeepStrictEqual(current, h)) throw new Error("The harness changed. Refresh and try again.")
  if (request.app && !isDeepStrictEqual(await client.bundle(h), request.app))
    throw new Error("The bundled app changed. Refresh and try again.")

  let note
  if (request.enabled !== undefined) {
    const saved = harness(await client.send("PATCH", base(h), { enabled: request.enabled }))
    if (saved.id !== h.id || saved.name !== h.name || saved.wanted !== request.enabled)
      throw new Error("Couldn’t confirm the preference. Refresh and try again.")
    note = "Preference saved."
  } else {
    note = await startOperation(client, h, request)
  }
  const refreshed = find(await client.load(), h)
  if (request.enabled !== undefined && refreshed.wanted !== request.enabled)
    throw new Error("The preference changed again. Refresh and try again.")
  if (request.enabled === undefined && isDeepStrictEqual(refreshed, h))
    return details(client, { ...refreshed, mutable: false }, offset, note)
  return details(client, refreshed, offset, note)
}

async function startOperation(client, h, request) {
  let suffix
  if (request.app) suffix = "/bundled-app/update"
  else if (request.methodId) suffix = "/install"
  else if (request.update) suffix = "/update"
  else throw new Error("Unknown harness operation.")
  const body = request.methodId ? { methodId: request.methodId } : {}
  const receipt = await client.send("POST", base(h) + suffix, body, 202)
  if (receipt?.accepted !== true)
    throw new Error("Couldn’t confirm the operation. Refresh to check its status.")
  if (request.methodId) return "Installation requested. Refresh to check progress."
  return "Update requested. Refresh to check progress."
}
