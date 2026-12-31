import { harnessRow, majorWarning, progressText } from "./settings-updates.mjs"
import { updatePlan } from "./update-component.mjs"

const pageSize = 180

function releaseLabel(row) {
  const { status, server } = row
  if (!status.server) return "Unavailable"
  if (!server?.available) return status.server.current
  if (server.version === status.server.current)
    return server.version + " · Build " + server.currentBuild + " → " + server.build
  return status.server.current + " → " + server.version
}

function statusText(row) {
  const { server, status } = row
  if (row.message) return row.message
  if (status.server?.database === "migrating") return "Updating data…"
  if (status.server?.database === "failed") return "Data update failed"
  if (row.pending && !status.server) return "Reconnecting to " + row.name + "…"
  if (!status.server) return "Check the connection to this computer."
  if (status.run?.state !== "idle") return progressText(status.run)
  if (row.pending) return "Waiting for server " + row.pending.version + "…"
  if (server?.phase === "installing") return "Installing…"
  if (server?.phase === "draining") return "Pausing chats…"
  if (server?.phase === "failed") return server.message || "The last server update failed."
  if (row.host.local) return "Managed by the Codevisor app"
  if (!server) return "Choose Check for Updates to look for a server release."
  const channel = server.channel === "alpha" ? "Alpha" : "Stable"
  return channel + " · " + (server.available ? "Update available" : "No newer release reported")
}

function automatic(row) {
  if (!row.ready) return undefined
  const selected = row.items.filter((item) => item.latest && !item.major)
  if (row.available || selected.length) return updatePlan(row, row.available, selected)
  return undefined
}

function updateAction(title, plans, actions) {
  const descriptions = plans.map(({ row, server, selected }) => {
    const items = selected.map((item) => item.name + " " + item.latest)
    if (server) items.unshift("Codevisor server " + releaseLabel(row))
    return row.name + " — " + items.join(", ") + "."
  })
  let detail = descriptions.join(" ")
  const amount = plans.reduce((n, plan) => n + plan.selected.length + Number(!!plan.server), 0)
  if (detail.length > 1450)
    detail =
      amount +
      " updates on " +
      plans.length +
      " computers. Review the versions in Updates before continuing."
  const restart = plans.some((plan) => plan.server)
    ? " Computers with a server update will disconnect while the server restarts."
    : ""
  const warnings = plans.flatMap(({ selected }) =>
    selected.filter((item) => item.major).map(majorWarning)
  )
  const confirm = [
    "Install these updates?",
    detail,
    ...warnings,
    "Codevisor will pause affected chats and continue them after the update." + restart
  ].join(" ")
  return { title, confirm, change: () => actions.start(plans) }
}

function machineGroup(row, actions, multiple) {
  const controls = []
  if (row.status.pause)
    controls.push({
      title: "Stop Update",
      confirm: "Stop the update on " + row.name + "? Paused chats will resume.",
      change: () => actions.cancel(row)
    })
  if (row.available) controls.push(updateAction("Update", [updatePlan(row, true, [])], actions))
  const batch = automatic(row)
  if (multiple && batch && (batch.server ? 1 : 0) + batch.selected.length > 1)
    controls.push(updateAction("Update Computer", [batch], actions))
  const machine = {
    title: row.host.local ? "Local server" : "Codevisor server",
    value: releaseLabel(row),
    detail: statusText(row),
    actions: controls
  }
  const entries = row.items.map((item) => {
    const entry = harnessRow(row, item, false)
    if (row.ready && item.latest)
      entry.actions = [updateAction("Update", [updatePlan(row, false, [item])], actions)]
    return entry
  })
  if (!row.status.report) entries.push({ title: "Harness status unavailable" })
  else if (!entries.length) entries.push({ title: "No installed harnesses reported" })
  return { title: row.name, rows: [machine, ...entries], note: row.error ?? "" }
}

function section(groups, offset) {
  const result = []
  let start = offset,
    available = pageSize
  for (const group of groups) {
    if (start >= group.rows.length) {
      start -= group.rows.length
      continue
    }
    const rows = group.rows.slice(start, start + available)
    result.push({ ...group, rows })
    start = 0
    available -= rows.length
    if (!available) break
  }
  return result
}

export function updateCenterPage(model, actions, offset = 0) {
  const plans = model.rows.map(automatic).filter(Boolean)
  const groups = model.rows.map((row) => machineGroup(row, actions, plans.length > 1))
  const buttons = []
  const notes = ["Blood releases are separate. Update All skips major harness upgrades."]
  if (model.notice) notes.unshift(model.notice)
  if (!model.release)
    notes.push("The synced update channel is unavailable. Server updates are paused.")
  if (model.rows.some((row) => row.ready))
    buttons.push({
      title: "Check for Updates",
      confirm:
        "Check this Mac and connected computers for updates? This contacts release services and harness providers.",
      change: actions.check
    })
  const count = plans.reduce((n, plan) => n + plan.harnessIds.length + Number(!!plan.server), 0)
  if (count > 1) buttons.push(updateAction("Update All", plans, actions))
  buttons.push({ title: "Refresh Status", run: actions.reload })
  if (groups.reduce((n, group) => n + group.rows.length, 0) > offset + pageSize)
    buttons.push({ title: "More", run: () => updateCenterPage(model, actions, offset + pageSize) })
  const page = {
    title: "Updates",
    note: notes.join(" "),
    groups: section(groups, offset),
    actions: buttons,
    updating: model.rows.some((row) => row.busy),
    observe: actions.observe
  }
  if (offset > 0) page.back = () => updateCenterPage(model, actions, offset - pageSize)
  return page
}
