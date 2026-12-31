import { isDeepStrictEqual } from "node:util"

import { timestamp, validId } from "./records.mjs"
import { projectUpdates } from "./updates.mjs"

const pageSize = 198
const separateReleases = "Blood releases are separate. This page checks harnesses on this Mac only."
const changed = "Update status changed. Refresh Status and check for updates again."
const pauseNotice = "Codevisor will pause affected chats and continue them after the update."
const origins = new Set(["brew", "npm", "uv", "curl", "standalone", "unknown"])
const sources = new Set(["brew", "npm", "pypi", "github", "releaseChannel"])
const readinessLabels = new Map([
  ["ready", "Ready"],
  ["disabled", "Disabled"],
  ["blocked", "Needs attention"],
  ["signInRequired", "Needs attention"],
  ["notInstalled", "Not installed"],
  ["installing", "Installing…"],
  ["uninstalling", "Uninstalling…"]
])

export async function updatesPanel({ get, write, info, refresh }) {
  const server = identity(info)
  if (!server) {
    const note = "Connect to the installed local server. " + separateReleases
    return { title: "Updates", groups: [], note }
  }

  let current
  const interactive = typeof write === "function"
  const statusNow = () => readStatus(get, server.id, interactive)

  async function load(result = {}) {
    const status = await statusNow()
    if (!isDeepStrictEqual(identity(info), server)) throw new Error(changed)

    const same = isDeepStrictEqual(result.status, status)
    if (result.observing && same) return undefined
    const check = same ? result.check : undefined
    const items = harnesses(status, check)
    const model = {
      status,
      version: version(server.version) || "Connected",
      interactive,
      notice:
        result.check && !check
          ? "Local status changed. Check for updates again when ready."
          : result.notice,
      observe: () => load({ status, check, observing: true }),
      reload: () => {
        if (current !== model || !canChange(model)) return load()
        return load({ status, check })
      },
      submit: (request) => submit(model, request, canChange),
      cancel: () => submit(model, (send) => cancelRun(send, get, status.run), canCancel),
      items
    }
    current = model
    return page(model)
  }

  async function submit(model, request, eligible) {
    if (current !== model || !eligible(model)) throw new Error(changed)
    current = undefined
    const fresh = await statusNow()
    if (!isDeepStrictEqual(identity(info), server)) throw new Error(changed)
    if (!isDeepStrictEqual(fresh, model.status)) throw new Error(changed)

    try {
      const result = await request(write).finally(refresh)
      return load({ ...result, status: fresh })
    } catch {
      throw new Error("Couldn’t confirm the request. Refresh Status before trying again.")
    }
  }

  return load()
}

export function identity(info) {
  if (info?.kind !== "local" || info.platform !== "darwin") return undefined
  if (!validId(info.id) || !validId(info.machineId) || !info.version) return undefined
  return { id: info.id, machineId: info.machineId, version: info.version }
}

export async function readStatus(get, serverId, interactive) {
  const [run, report] = await Promise.allSettled([readRun(get), readReport(get, serverId)])
  const status = { run: run.value, report: report.value }
  if (interactive && harnessPause(status)) {
    status.pause = await readPause(get, status.run).catch(() => undefined)
  }
  return status
}

function harnessPause({ run, report }) {
  if (!report || run?.state !== "pausing" || !run.harnessIds.length || run.pausing === 0)
    return false
  const known = new Set(report.rows.map(({ id }) => id))
  return run.harnessIds.every((id) => known.has(id))
}

async function readPause(get, run) {
  const drain = await get("restart/drain")
  ensure(drain?.state === "draining" && timestamp(drain.startedAt))
  ensure(drain.remaining === run.pausing)
  ensure(isDeepStrictEqual(drain.harnessIds, run.harnessIds.toSorted()))
  return drain.startedAt
}

function canCancel({ interactive, status }) {
  return interactive && !!status.pause
}

export async function cancelRun(write, get, run) {
  const receipt = validateRun(await write("DELETE", "updates/run", undefined, 200))
  if (receipt.state !== "idle") {
    ensure(receipt.state === "pausing" && receipt.startedAt === run.startedAt)
    ensure(isDeepStrictEqual(receipt.harnessIds, run.harnessIds))
  }
  ensure((await readRun(get)).state === "idle")
  return { notice: "Update cancelled. Paused chats will resume." }
}

function cancelAction(model) {
  const ids = new Set(model.status.run.harnessIds)
  const names = model.items.filter((item) => ids.has(item.id)).map((item) => item.name)
  const affected =
    names.length > 4 ? names.length + " harnesses" : new Intl.ListFormat("en").format(names)
  return {
    title: "Stop Update",
    confirm: "Stop the update for " + affected + " on this Mac? Paused chats will resume.",
    change: model.cancel
  }
}

async function readRun(get) {
  return validateRun(await get("updates/run"))
}

export function validateRun(run) {
  projectUpdates([], run)
  ensure(timestamp(run?.startedAt))
  ensure(Number.isSafeInteger(run.pausing) && run.pausing >= 0)
  if (run.state !== "pausing") ensure(run.pausing === 0)
  if (run.state !== "updating") ensure(run.currentHarnessId === undefined)
  if (run.state === "idle") ensure(run.harnessIds.length === 0)
  const { state, harnessIds, currentHarnessId, pausing, startedAt } = run
  return { state, harnessIds: [...harnessIds], currentHarnessId, pausing, startedAt }
}

async function readReport(get, serverId) {
  const doc = await get("sync/harness-readiness")
  ensure(doc?.namespace === "harness-readiness" && Array.isArray(doc.entries))
  const local = doc.entries.filter(
    (entry) => typeof entry?.key === "string" && entry.key.toLowerCase() === serverId.toLowerCase()
  )
  ensure(local.length === 1 && local[0].key === serverId)
  const { value, deleted, timestamp: stamp } = local[0]
  ensure(deleted === undefined || deleted === false)
  ensure(Number.isSafeInteger(stamp?.wallMs) && Number.isSafeInteger(stamp.counter))
  ensure(stamp.wallMs >= 0 && stamp.counter >= 0 && validId(stamp.deviceId))
  ensure(Array.isArray(value?.harnesses))
  const { wallMs, counter, deviceId } = stamp
  return { rows: installedRows(value.harnesses), stamp: { wallMs, counter, deviceId } }
}

function installedRows(entries) {
  const seen = new Set()
  const rows = []
  for (const row of entries) {
    if (row?.id?.startsWith("custom:")) continue
    ensure(validId(row?.id) && !seen.has(row.id.toLowerCase()))
    seen.add(row.id.toLowerCase())
    ensure(readinessLabels.has(row.state))
    ensure(row.installed === undefined || typeof row.installed === "boolean")
    const busy = row.state === "installing" || row.state === "uninstalling"
    const installed = row.installed ?? ["ready", "signInRequired"].includes(row.state)
    if (!busy && (!installed || row.state === "notInstalled")) continue
    ensure(typeof row.name === "string" && /^[\p{L}\p{N}][\p{L}\p{N} +()-]{0,89}$/u.test(row.name))
    ensure(row.version === undefined || version(row.version))
    rows.push({ id: row.id, name: row.name, state: row.state, busy, version: row.version })
  }
  return rows
}

export function version(value) {
  if (typeof value !== "string" || value.length > 128) return ""
  return /^v?\d+(?:\.\d+)*(?:[-+][\w.+-]+)?$/.test(value) ? value : ""
}

function ensure(condition) {
  if (!condition) throw new Error("Invalid update information.")
}

function canChange(model) {
  if (!model.interactive || model.status.run?.state !== "idle") return false
  return model.items.length > 0 && !model.items.some((item) => item.busy)
}

export async function checkUpdates(write, items) {
  const harnessIds = items.map((item) => item.id)
  const catalog = await write("POST", "harnesses/check-updates", { harnessIds }, 200)
  return checkedCatalog(catalog, harnessIds)
}

export function checkedCatalog(catalog, harnessIds) {
  const projection = projectUpdates(catalog)
  const available = new Set(
    projection.items.filter((item) => item.available).map((item) => item.id)
  )
  const requested = new Set(harnessIds)
  const check = new Map()
  for (const harness of catalog) {
    if (!requested.has(harness.id)) continue
    const result = checkedHarness(harness, available.has(harness.id))
    const checkedAt = harness.updateInfo?.checkedAt
    if (result.installed && timestamp(checkedAt)) {
      result.checkedAt = new Date(checkedAt).toISOString().slice(0, 16).replace("T", " ") + " UTC"
    }
    check.set(harness.id, result)
  }
  return { check }
}

function checkedHarness(harness, available) {
  const { name, lifecycle, readiness, updateInfo: update, settings } = harness
  const phase = lifecycle?.phase
  if (phase === "installing" || phase === "uninstalling") {
    return { name, status: readinessLabels.get(phase), busy: true }
  }
  if (phase === "updating" || phase === "pendingUpdate") {
    return { name, status: "Updating…", busy: true }
  }
  if (settings?.global?.installed === false || readiness?.state !== "ready") {
    return { name, status: "Unavailable" }
  }
  if (phase === "failed" && lifecycle.failedPhase && lifecycle.failedPhase !== "updating") {
    return { name, status: "Needs attention" }
  }
  if (appManaged(update, readiness)) {
    return { name, status: "Managed by the desktop app" }
  }
  if (!supported(harness, update)) {
    return { name, status: "No supported update source" }
  }

  const installed = version(update.installedVersion)
  const latest = version(update.latestVersion)
  const mismatch = readiness.version !== undefined && readiness.version !== installed
  if (!installed || !latest || mismatch) {
    return { name, status: "Couldn’t verify versions" }
  }
  const failed = phase === "failed"
  if (!available) return { name, installed, status: failed ? "Update failed" : "Up to date" }
  const major = update.notes !== undefined
  const status = failed ? "Update failed" : "Update available"
  return { name, installed, latest, status, failed, major }
}

function appManaged(update, readiness) {
  return (
    update?.installOrigin === "appBundle" ||
    update?.source === "sparkle" ||
    update?.channel === "app" ||
    /\.app[/\\]/i.test(readiness.path)
  )
}

function supported(harness, update) {
  return (
    harness.source === "registry" &&
    origins.has(update?.installOrigin) &&
    sources.has(update?.source)
  )
}

export function harnesses({ report, run }, check) {
  return (report?.rows ?? []).map((row) => {
    const progress = harnessProgress(run, row.id)
    if (progress) return { ...row, status: progress, busy: true }
    if (row.busy || !check) return row
    const result = check.get(row.id)
    if (!result || result.name !== row.name) return { ...row, status: "Not checked" }
    if (row.version && result.installed && result.installed !== row.version) {
      return { ...row, status: "Version changed. Check again." }
    }
    return { ...row, ...result }
  })
}

function harnessProgress(run, id) {
  const index = run?.harnessIds.indexOf(id) ?? -1
  if (index < 0) return undefined
  if (run.state === "pausing") return "Pausing chats…"
  if (run.state === "continuing") return "Continuing chats…"
  if (run.state !== "updating") return undefined
  if (id === run.currentHarnessId) return "Updating…"
  if (index > run.harnessIds.indexOf(run.currentHarnessId)) return "Waiting to update…"
  return undefined
}

export function progressText(run) {
  if (!run) return "Update status unavailable"
  switch (run.state) {
    case "idle":
      return "Ready"
    case "pausing":
      if (!run.pausing) return "Pausing chats…"
      return run.pausing === 1 ? "Pausing 1 chat…" : `Pausing ${run.pausing} chats…`
    case "updating": {
      const number = run.harnessIds.indexOf(run.currentHarnessId) + 1
      if (!number) return "Preparing updates…"
      return `Updating harness ${number} of ${run.harnessIds.length}…`
    }
    case "holding":
      return "Waiting for an app update…"
    case "restarting":
      return "Server restarting…"
    case "continuing":
      return "Continuing chats…"
  }
  return undefined
}

function page(model, offset = 0) {
  const { items, notice } = model
  const { run, report } = model.status
  const editable = canChange(model)
  const visible = items.slice(offset, offset + pageSize)
  const rows = visible.map((item) => harnessRow(model, item, editable))
  if (!report)
    rows.push({ title: "Local harness readiness unavailable", detail: "Try Refresh Status." })
  else if (!rows.length) rows.push({ title: "No installed harnesses reported" })

  const count = items.filter((item) => item.latest).length
  const title = count === 1 ? "1 harness update available" : `${count} harness updates available`
  const server = { title: "Local server", value: model.version, detail: progressText(run) }
  const result = {
    title: "Updates",
    note: notice ? notice + " " + separateReleases : separateReleases,
    groups: [
      { title: "This Mac", rows: [server] },
      { title: count ? title : "Harnesses", rows, note: guidance(model, editable) }
    ],
    actions: pageActions(model, offset, visible, editable)
  }
  if (offset) result.back = () => page(model, offset - pageSize)
  else {
    result.observe = model.observe
    result.updating = !!run && run.state !== "idle"
  }
  return result
}

function pageActions(model, offset, visible, editable) {
  const actions = []
  if (editable) {
    actions.push({
      title: "Check for Updates",
      change: () => model.submit((write) => checkUpdates(write, model.items))
    })
    const batch = visible.filter((item) => item.latest && !item.major)
    if (batch.length > 1) actions.push(batchAction(model, batch))
  }
  if (canCancel(model)) actions.push(cancelAction(model))
  actions.push({ title: "Refresh Status", run: model.reload })
  if (offset + pageSize < model.items.length) {
    actions.push({ title: "More", run: () => page(model, offset + pageSize) })
  }
  return actions
}

function guidance({ interactive, items, status }, editable) {
  if (!status.run || !status.report) return "Refresh Status to retry the local connection."
  if (status.run.state !== "idle") return "This page refreshes automatically while updates run."
  if (!interactive) return "Open in interactive mode to check for and install harness updates."
  if (!editable) return "Use Refresh Status to see changes on this Mac."
  if (items.some((item) => item.major)) return "Major updates require individual confirmation."
  return "Refresh Status reads local progress. Check for Updates asks the server for the latest harness versions."
}

export function harnessRow(model, item, editable) {
  const detail = [readinessLabels.get(item.state)]
  if (item.latest) detail.push(`${item.installed} → ${item.latest}`)
  else if (item.installed) detail.push(item.installed)
  else if (item.version) detail.push(item.version)
  if (item.major) detail.push("Major update")
  if (item.checkedAt) detail.push("Checked " + item.checkedAt)
  const row = { title: item.name, detail: detail.join(" · ") }
  if (item.status && item.status !== detail[0]) row.value = item.status
  if (editable && item.latest) row.actions = [singleAction(model, item)]
  return row
}

function singleAction(model, item) {
  const prompt = [`Update ${item.name} from ${item.installed} to ${item.latest}?`]
  if (item.major) prompt.push(majorWarning(item))
  prompt.push(pauseNotice)
  return {
    title: item.failed ? "Try Again" : "Update",
    confirm: prompt.join(" "),
    change: () => model.submit((write) => startOne(write, item.id))
  }
}

export function majorWarning(item) {
  if (item.id === "opencode" && /^v?2\./.test(item.latest)) {
    return "OpenCode 2 drops support for version 1 plugins and language servers. It reads instructions only from AGENTS.md."
  }
  return "This major update may break compatibility with your existing setup."
}

async function startOne(write, id) {
  const receipt = await write("POST", `harnesses/${encodeURIComponent(id)}/update`, undefined, 202)
  ensure(receipt?.accepted === true && receipt.lifecycle?.phase === "updating")
  return { notice: "Harness update accepted. Progress refreshes automatically." }
}

function batchAction(model, batch) {
  const harnessIds = batch.map((item) => item.id)
  return {
    title: model.items.length > pageSize ? "Update This Page" : "Update All",
    confirm: `Update ${batch.length} harnesses on this page? Major updates are excluded. ${pauseNotice}`,
    change: () => model.submit((write) => startBatch(write, harnessIds))
  }
}

async function startBatch(write, harnessIds) {
  const receipt = await write("POST", "updates/run", { harnessIds }, 202)
  const run = validateRun(receipt?.run)
  ensure(receipt.server === undefined && run.harnessIds.length > 0)
  ensure(run.harnessIds.every((id) => harnessIds.includes(id)))
  if (run.harnessIds.length < harnessIds.length) {
    return {
      notice: `The server accepted ${run.harnessIds.length} of ${harnessIds.length} updates. Check again when they finish.`
    }
  }
  return { notice: "Harness updates accepted. Progress refreshes automatically." }
}
