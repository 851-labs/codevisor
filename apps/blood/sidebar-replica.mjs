import { hash, randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { isUuid } from "../../packages/db/src/ids.ts"
import { latestSyncTimestamp, nextSyncTimestamp } from "../../packages/sync/src/entries.ts"
import { isProfileRecord } from "./local-profile.mjs"
import { validId } from "./records.mjs"

const device = "blood-" + randomUUID()
const pins = "sidebar.pinnedWorkspaces"
const sections = "workspace-sections"

function check(test) {
  if (!test) throw new Error("Sidebar information changed")
}

function scope(info) {
  check(info?.kind === "local" && validId(info.id) && validId(info.machineId))
  check(info.cloudDeviceId == null || validId(info.cloudDeviceId))
  return hash("sha256", JSON.stringify([info.id, info.machineId, info.cloudDeviceId]))
}

export function layoutChoice(repo, info) {
  const read = repo("sidebar-sync")
  const owner = scope(info)

  function load() {
    const { profile, save } = read()
    const raw = profile.enabled ?? []
    check(
      Array.isArray(raw) &&
        raw.every((key) => typeof key === "string" && /^[a-f0-9]{64}$/.test(key))
    )
    const enabled = raw.includes(owner)
    function choose(next) {
      if (enabled === next) return
      profile.enabled = next ? raw.concat(owner) : raw.filter((key) => key !== owner)
      save()
      check(load().enabled === next)
    }
    return { enabled, choose }
  }
  async function verify(get) {
    check(scope(await get("info")) === owner)
  }
  function acquire() {
    return read().acquire()
  }
  return { load, verify, acquire }
}

function relevant(entry, namespace) {
  return namespace === sections ? /^(?:member|section):/i.test(entry.key) : entry.key === pins
}

export function sidebarRecords(doc, namespace) {
  check(doc?.namespace === namespace && Array.isArray(doc.entries))
  const keys = new Set()
  const entries = []
  for (const item of doc.entries) {
    check(isProfileRecord(item) && typeof item.key === "string")
    if (!relevant(item, namespace)) continue
    const { key, value, timestamp, deleted = false } = item
    const canonical = key.toLowerCase()
    check(!keys.has(canonical) && typeof deleted === "boolean" && Object.hasOwn(item, "value"))
    keys.add(canonical)
    check(Number.isSafeInteger(timestamp?.wallMs) && timestamp.wallMs >= 0)
    check(Number.isSafeInteger(timestamp.counter) && timestamp.counter >= 0)
    check(typeof timestamp.deviceId === "string" && timestamp.deviceId.length > 0)
    if (namespace === sections) {
      check(key === canonical && isUuid(key.slice(key.indexOf(":") + 1)))
      if (!deleted && key.startsWith("section:")) {
        check(
          typeof value?.name === "string" &&
            value.name.trim().length > 0 &&
            value.name.length <= 128
        )
        check(!/[\p{Cc}\p{Cs}]/u.test(value.name))
        check(typeof value.position === "string" && /^[0-9a-f]{1,256}$/.test(value.position))
      } else if (!deleted) check(typeof value?.section === "string" && isUuid(value.section))
    }
    entries.push({ key, value, timestamp, deleted })
  }
  return { namespace, entries: entries.toSorted((a, b) => a.key.localeCompare(b.key)) }
}

export function sidebarDocuments({ preferences, sections: groups }) {
  return {
    preferences: sidebarRecords(preferences, "client-preferences"),
    sections: sidebarRecords(groups, sections)
  }
}

export async function readSidebarDocuments(get) {
  const [preferences, groups] = await Promise.all([
    get("sync/client-preferences"),
    get("sync/workspace-sections")
  ])
  return sidebarDocuments({ preferences, sections: groups })
}

export function prepareEdits(previous, edits) {
  if (!edits.length) return undefined
  const byKey = new Map(previous.entries.map((item) => [item.key, item]))
  let last = latestSyncTimestamp(previous.entries)
  const entries = []
  for (const edit of edits) {
    last = nextSyncTimestamp(device, last, Date.now())
    check(Number.isSafeInteger(last.counter) && relevant(edit, previous.namespace))
    const item = { ...edit, timestamp: last }
    byKey.set(item.key, { deleted: false, ...item })
    entries.push(item)
  }
  check(Buffer.byteLength(JSON.stringify(entries)) <= 900000)
  const { namespace } = previous
  const next = sidebarRecords({ namespace, entries: Array.from(byKey.values()) }, namespace)
  return {
    next,
    apply: async (write) => {
      const saved = await write("PUT", "sync/" + namespace, { entries })
      check(isDeepStrictEqual(sidebarRecords(saved, namespace), next))
    }
  }
}

export function orderEdit(navigation, id, order) {
  if (!order) return undefined
  const row = navigation.workspaces.find((item) => item.id === id)
  check(row && validId(id) && Number.isSafeInteger(order.expectedRevision + 1))
  const update = {
    sidebarPosition: order.position,
    sidebarOrderRevision: order.expectedRevision + 1
  }
  const workspaces = navigation.workspaces.map((w) => (w === row ? { ...w, ...update } : w))
  return {
    next: { ...navigation, workspaces },
    apply: async (write) => {
      const saved = await write("PATCH", "workspaces/" + id, { sidebarOrder: order })
      for (const key of ["id", "serverId", "projectId", "createdAt"])
        check(saved?.[key] === row[key])
      check(
        saved.sidebarPosition === update.sidebarPosition &&
          saved.sidebarOrderRevision === update.sidebarOrderRevision
      )
    }
  }
}
