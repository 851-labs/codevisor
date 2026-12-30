import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { validId } from "./records.mjs"
import { serverPreferences } from "./server-preferences.mjs"

const route = "sync/settings"
const retentionKey = "archivedChatRetention"
const analyticsKey = "shareAnalytics"
const reportsKey = "shareCrashReports"
const keys = new Set([retentionKey, analyticsKey, reportsKey])
const periods = new Map([
  ["7-days", "After 7 days"],
  ["30-days", "After 30 days"],
  ["90-days", "After 90 days"],
  ["never", "Never"]
])
const retentionNote =
  "Archived chats and their attachments are deleted on all your machines after this long. So are images left in a draft."
const privacyNote =
  "Anonymous, and applies to every computer on your account. Prompts, responses, code, file paths, browser content, and terminal commands are never included."

export async function privacyPanel({ get, write, info, refresh }, voice = false) {
  const server = { id: info.id, machineId: info.machineId, version: info.version }
  let deviceId
  let saving = false

  async function load() {
    try {
      return render(settings(await get(route)))
    } catch {
      return unavailable(load)
    }
  }

  function render(snapshot) {
    if (!write) return general(snapshot.preferences)
    const targets = snapshot.entries.filter((entry) => keys.has(entry.key))
    const originals = structuredClone(targets)
    const page = general(snapshot.preferences, {
      back: load,
      save: (key, value) =>
        save(
          originals.find((item) => item.key === key),
          key,
          value
        )
    })
    if (voice) page.voice_enabled = true
    return page
  }

  async function save(expected, key, value) {
    if (saving) throw new Error("A settings change is already in progress.")
    saving = true
    try {
      const current = await recheck(get, info, server, key, expected)
      deviceId ??= randomUUID()
      const timestamp = nextTimestamp(current.entries, deviceId)
      const saved = await persist({ get, write, refresh }, { key, value, timestamp })
      return render(saved)
    } finally {
      saving = false
    }
  }

  return load()
}

function general(preferences, editor) {
  const { retention, analytics, crash_reports: reports } = preferences
  return {
    title: "General",
    groups: [
      { title: "Archived Chats", rows: [retentionRow(retention, editor)], note: retentionNote },
      {
        title: "Privacy",
        rows: [
          toggle("Share usage analytics", analyticsKey, analytics, editor),
          toggle("Send crash and error reports", reportsKey, reports, editor)
        ],
        note: privacyNote
      }
    ]
  }
}

function retentionRow(current, editor) {
  const row = { title: "Delete archived chats", value: periods.get(current) }
  if (!editor) return row
  const run = () => {
    const rows = Array.from(periods, ([key, title]) => periodRow(key, title, current, editor))
    return {
      title: row.title,
      groups: [{ title: "Archived Chats", rows, note: retentionNote }],
      back: editor.back
    }
  }
  return { ...row, actions: [{ title: "Choose…", run }] }
}

function periodRow(key, title, current, editor) {
  if (key === current) return { title, value: "Selected" }
  const action = { title: "Select", change: () => editor.save(retentionKey, key) }
  const order = [...periods.keys()]
  if (order.indexOf(key) < order.indexOf(current)) {
    action.destructive = true
    action.confirm = `Delete archived chats ${title.toLowerCase()}? Older archived chats, attachments and draft images may be permanently deleted on all your machines.`
  }
  return { title, actions: [action] }
}

function toggle(title, key, state, editor) {
  const checked = state !== "off"
  const row = { title, checked }
  if (state === "unset") row.detail = "On by default on Mac. No choice has been synced yet."
  if (!editor) return { ...row, value: checked ? "On" : "Off" }

  const action = {
    title: checked ? "Turn Off" : "Turn On",
    change: () => editor.save(key, !checked)
  }
  if (!checked) action.confirm = `${title} on every computer on your account?`
  return { ...row, actions: [action] }
}

function unavailable(run) {
  const row = {
    title: "Couldn’t load archived chat and privacy settings.",
    actions: [{ title: "Try Again", run }]
  }
  return { title: "General", groups: [{ title: "Privacy", rows: [row] }] }
}

function settings(document) {
  const entries = document.entries.map(withRetentionDefault)
  const preferences = serverPreferences({ namespace: document.namespace, entries })
  return { preferences, entries: document.entries }
}

function withRetentionDefault(entry) {
  if (entry.key !== retentionKey || !Object.hasOwn(entry, "value")) return entry
  if (entry.value === undefined || periods.has(entry.value)) return entry
  return { ...entry, value: "30-days" }
}

async function recheck(get, info, server, key, expected) {
  try {
    const identity = await get("info")
    if (!sameServer(server, identity)) throw new Error()
    const current = settings(await get(route))
    const latest = current.entries.find((item) => item.key === key)
    if (!sameServer(server, info) || !isDeepStrictEqual(latest, expected)) throw new Error()
    return current
  } catch {
    throw new Error("Couldn’t verify the current setting. Reload General and try again.")
  }
}

function sameServer(server, info) {
  return (
    info.kind === "local" &&
    validId(info.id) &&
    validId(info.machineId) &&
    info.id === server.id &&
    info.machineId === server.machineId &&
    info.version === server.version
  )
}

function nextTimestamp(entries, deviceId) {
  let wallMs = Date.now()
  let counter = 0
  for (const { timestamp } of entries) {
    if (timestamp.wallMs < wallMs) continue
    if (timestamp.wallMs > wallMs) counter = 0
    wallMs = timestamp.wallMs
    counter = Math.max(counter, timestamp.counter + 1)
  }
  if (!Number.isSafeInteger(counter)) throw new Error("Couldn’t advance the settings clock.")
  return { wallMs, counter, deviceId }
}

async function persist({ get, write, refresh }, entry) {
  try {
    const merged = await merge(write, refresh, entry)
    verify(settings(merged), entry)
    const saved = settings(await get(route))
    verify(saved, entry)
    return saved
  } catch {
    throw new Error("Couldn’t confirm the change. Reload General to check the saved setting.")
  }
}

async function merge(write, refresh, entry) {
  try {
    return await write("PUT", route, { entries: [structuredClone(entry)] }, 200)
  } finally {
    refresh()
  }
}

function verify(snapshot, entry) {
  const saved = snapshot.entries.find((item) => item.key === entry.key)
  if (!saved || saved.deleted || saved.value !== entry.value) throw new Error()
  if (!isDeepStrictEqual(saved.timestamp, entry.timestamp)) throw new Error()
}
