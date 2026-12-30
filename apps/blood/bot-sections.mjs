import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { latestSyncTimestamp, nextSyncTimestamp } from "../../packages/sync/src/entries.ts"
import { botLabel } from "./bot-roster.mjs"
import { validId } from "./records.mjs"
import { workspaceSections } from "./sections.mjs"

function check(condition) {
  if (!condition) throw new Error("Bot sections changed")
}

function entries(document) {
  check(document?.namespace === "bot-sections" && Array.isArray(document.entries))
  const result = new Map()
  for (const item of document.entries) {
    const { key, value, deleted = false, timestamp } = item
    check(typeof key === "string" && /^(?:member|section):[a-z0-9_-]{1,128}$/.test(key))
    check(!result.has(key) && typeof deleted === "boolean" && Object.hasOwn(item, "value"))
    check(Number.isSafeInteger(timestamp.wallMs) && timestamp.wallMs >= 0)
    check(Number.isSafeInteger(timestamp.counter) && timestamp.counter >= 0)
    check(typeof timestamp.deviceId === "string" && timestamp.deviceId.length > 0)
    if (!deleted && key.startsWith("section:")) {
      check(validTitle(value.name))
      check(typeof value.position === "string" && /^[0-9a-f]{12,255}[1-9a-f]$/.test(value.position))
    } else if (!deleted) check(validId(value.section))
    result.set(key, { key, value, deleted, timestamp })
  }
  return result
}

function validTitle(name) {
  return (
    typeof name === "string" &&
    name.length > 0 &&
    name.length <= 128 &&
    name.trim() === name &&
    botLabel(name) === name &&
    name.isWellFormed()
  )
}

export function botSectionLabels(document) {
  if (document?.namespace !== "bot-sections") return []
  const { sections } = workspaceSections([], {
    namespace: "workspace-sections",
    entries: document.entries
  })
  return sections.filter((item) => validTitle(item.title))
}

function layoutOf(directory) {
  const sections = botSectionLabels(directory.sections)
  const rows = directory.rows.map(({ id, section }) => ({ id, section: section ?? "" }))
  return { revision: randomUUID(), sections, rows }
}

function between(lower, upper, id) {
  if (lower && upper) check(lower < upper)
  const start = lower ?? upper?.slice(0, 12) ?? "ffffffffffff"
  let prefix = ""
  for (let index = 0; index < 980; index++) {
    const low = Number.parseInt(start[index] ?? "0", 16)
    const high = upper?.[index] ? Number.parseInt(upper[index], 16) : 16
    if (high - low > 1) {
      const middle = Math.floor((low + high) / 2).toString(16)
      const position = prefix + middle + "8" + id.replaceAll("-", "") + "8"
      check(position.length <= 256 && (!lower || position > lower) && (!upper || position < upper))
      return position
    }
    prefix += low.toString(16)
    if (low < high) upper = undefined
  }
  throw new Error("No room between sections")
}

function headerChanges(request, offer) {
  const { action, key, title } = request
  const { records, layout } = offer
  const index = layout.sections.findIndex((section) => section.key === key)
  check(index >= 0)
  const value = records.get(key).value
  const changes = []
  if (action === "rename") {
    check(validTitle(title) && title !== value.name)
    changes.push({ key, value: { ...value, name: title } })
  } else {
    check(title === "")
    if (action === "delete") {
      for (const item of records.values()) {
        if (
          item.key.startsWith("member:") &&
          !item.deleted &&
          item.value.section.toLowerCase() === key.slice(8)
        )
          changes.push({ key: item.key, value: null, deleted: true })
      }
      changes.push({ key, value: null, deleted: true })
    } else {
      check(action === "up" || action === "down")
      const at = index + (action === "up" ? -1 : 1)
      check(at >= 0 && at < layout.sections.length)
      const others = layout.sections.filter((section) => section.key !== key)
      const positionAt = (i) => records.get(others[i]?.key)?.value.position
      check(/^[a-f0-9-]{36}$/.test(key.slice(8)))
      const position = between(positionAt(at - 1), positionAt(at), key.slice(8))
      changes.push({ key, value: { ...value, position } })
    }
  }
  return { changes, target: key }
}

function additions(request, offer) {
  const { id, action, key, title, revision } = request
  const { layout, records, routes } = offer
  check(Object.keys(request).length === 5 && revision === layout.revision)
  if (id === "") return headerChanges(request, offer)
  check(validId(id) && routes.get(id)?.state === "active")
  const member = "member:" + id.toLowerCase()
  const changes = []
  let target = key
  if (action === "create") {
    check(key === "" && validTitle(title) && layout.sections.length < 128)
    const last = layout.sections.at(-1)
    const uuid = randomUUID()
    target = "section:" + uuid
    const position = between(last && records.get(last.key).value.position, undefined, uuid)
    changes.push({ key: target, value: { name: title, position } })
  } else {
    check(action === "assign" && title === "")
    check(key === "" || layout.sections.some((item) => item.key === key))
  }
  check(layout.rows.find((row) => row.id === id)?.section !== target)
  if (target) changes.push({ key: member, value: { section: target.slice(8) } })
  else changes.push({ key: member, value: null, deleted: true })
  return { changes, target }
}

function verify(expected, document) {
  check(isDeepStrictEqual(entries(document), expected))
}

export function botSections(list, roster) {
  const device = randomUUID()
  let current

  function offer(key, directory) {
    current = undefined
    try {
      const records = entries(directory.sections)
      const layout = layoutOf(directory)
      const count = [...records.values()].filter(
        (item) => !item.deleted && item.key.startsWith("section:")
      ).length
      check(count === layout.sections.length)
      current = { key, layout, records: structuredClone(records), routes: directory.routes }
      return structuredClone(layout)
    } catch {
      return undefined
    }
  }

  async function change(key, request, write) {
    const issued = current
    check(issued && key === issued.key && key === roster())
    const { changes, target } = additions(request, issued)
    const fresh = await list()
    check(issued === current && key === roster() && isDeepStrictEqual(issued.routes, fresh.routes))
    verify(issued.records, fresh.sections)
    let latest = latestSyncTimestamp(fresh.sections.entries)
    const expected = new Map(issued.records)
    for (const item of changes) {
      latest = nextSyncTimestamp(device, latest, Date.now())
      check(Number.isSafeInteger(latest.counter))
      item.timestamp = latest
      expected.set(item.key, { deleted: false, ...item })
    }
    check(Buffer.byteLength(JSON.stringify(changes)) <= 900000)
    current = undefined
    const result = await write("PUT", "sync/bot-sections", { entries: changes })
    verify(expected, result)
    const saved = await list()
    check(key === roster() && isDeepStrictEqual(issued.routes, saved.routes))
    verify(expected, saved.sections)
    const layout = offer(key, saved)
    check(layout)
    if (request.id) check(layout.rows.find((row) => row.id === request.id)?.section === target)
    return { bot_list: key, key: target, layout }
  }
  return { offer, change }
}
