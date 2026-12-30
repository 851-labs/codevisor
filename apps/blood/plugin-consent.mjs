import { hash, randomUUID } from "node:crypto"
import { isDeepStrictEqual, types } from "node:util"

import { isProfileRecord } from "./local-profile.mjs"
import { identifier } from "./question-fields.mjs"
import { isMessageUuid } from "./quote-tags.mjs"
import { visible } from "./settings-plugin-details.mjs"

const noticeVersion = 1
const maxProfileBytes = 64 * 1024
const maxPluginId = 200
const maxName = 120
const maxPublisher = 120
const maxVersion = 64
const maxDescription = 2000
const maxCapabilities = 10_000
const ageRatings = new Set([4, 9, 13, 16, 18])
const effects = new Set(["read", "write", "external-write"])
const capabilityTypes = { tools: tool, events: named, skills: named, panes: pane, ingress }
const categories = Object.keys(capabilityTypes)
const catalogId = /^([a-zA-Z0-9][a-zA-Z0-9.-]*)\/([a-zA-Z0-9._-]+)$/
const privateText =
  /\S@\S|-----BEGIN\b|(?:pass(?:wd|phrase)|credential|cookie|(?:access|private|auth|ssh|signing)[ _-]?key)["']?\s*[:=]|\b(?:sk_|rk_live_|whsec_)[\w-]+|\b[\da-f]{32,}\b|\b[a-z][\w+.-]*:\S/i
const sending = new WeakSet()

export function pluginConsent(storage) {
  if (!synchronous(storage)) throw new Error("Expected synchronous plugin consent storage")

  function record(item, account = null) {
    const owner = accountScope(account)
    const body = catalogConsent(item)
    const entry = { id: randomUUID(), account: owner, key: keyFor(body), body }
    const { entries, persist } = outbox(storage)
    const others = entries.filter((old) => old.account !== owner || old.key !== entry.key)
    persist([...others, entry])
    return entry.id
  }

  async function flush(account, send) {
    const owner = accountScope(account)
    const outcome = { rejected: new Set(), failures: new Map() }
    if (owner === null || sending.has(storage)) return outcome
    if (typeof send !== "function") throw new Error("Expected a plugin consent sender")

    sending.add(storage)
    try {
      const pending = adopt(storage, owner)
      for (const entry of pending) {
        if (!current(outbox(storage).entries, entry)) continue
        if (await shouldSettle(entry, send, outcome)) settle(storage, entry)
      }
      return outcome
    } finally {
      sending.delete(storage)
    }
  }

  return { record, flush }
}

function accountScope(account) {
  if (account === null) return null
  if (!identifier(account) || /\s/u.test(account)) throw new Error("Invalid plugin consent account")
  return hash("sha256", account)
}

function keyFor(body) {
  return body.pluginId + ":" + body.consentKey
}

function adopt(storage, owner) {
  const { entries, persist } = outbox(storage)
  if (entries.some((entry) => entry.account === null)) {
    for (const entry of entries) entry.account ??= owner
    persist(entries)
  }
  return entries.filter((entry) => entry.account === owner)
}

function current(entries, entry) {
  const saved = entries.find((item) => item.id === entry.id)
  if (!saved) return false
  if (!isDeepStrictEqual(saved, entry)) throw new Error("Plugin consent changed")
  return true
}

async function shouldSettle(entry, send, outcome) {
  try {
    const result = await send(structuredClone(entry.body))
    if (result !== undefined && result?.ok !== true) throw new Error("Unconfirmed plugin consent")
    return true
  } catch (error) {
    if (error?.status === 400) {
      outcome.rejected.add(entry.id)
      return true
    }
    outcome.failures.set(entry.id, error)
    return false
  }
}

function settle(storage, entry) {
  const { entries, persist } = outbox(storage)
  if (current(entries, entry)) persist(entries.filter((item) => item.id !== entry.id))
}

export function catalogConsent(item) {
  if (!jsonRecord(item)) throw new Error("Invalid plugin catalog entry")
  return consent(item.id, item, capabilityCounts(item.capabilities))
}

function jsonRecord(value) {
  if (!isProfileRecord(value) || typeof value.toJSON === "function") return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function consent(pluginId, { name, version, description, ageRating }, capabilities) {
  const publisher = publisherOf(pluginId)
  if (!safeText(name, maxName)) throw new Error("Invalid plugin name")
  if (!safeText(version, maxVersion)) throw new Error("Invalid plugin version")
  if (description !== "" && !safeText(description, maxDescription))
    throw new Error("Invalid plugin description")
  if (ageRating !== undefined && !ageRatings.has(ageRating))
    throw new Error("Invalid plugin age rating")

  const consentKey = hash("sha256", pluginId + "|" + version)
  const metadata = { name, version, publisher, description, capabilities }
  if (ageRating !== undefined) metadata.ageRating = ageRating
  return { pluginId, consentKey, metadata, noticeVersion }
}

function publisherOf(id) {
  if (typeof id !== "string" || id.length > maxPluginId) throw new Error("Invalid plugin ID")
  const match = catalogId.exec(id)
  if (!match || !safeText(match[1], maxPublisher)) throw new Error("Invalid plugin publisher")
  const slug = match[2]
  if (slug === "." || slug === ".." || !safeText(slug, maxPluginId))
    throw new Error("Invalid plugin ID")
  return match[1].toLowerCase()
}

function safeText(value, limit) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= limit &&
    visible(value, limit) === value &&
    !privateText.test(value.normalize("NFKC"))
  )
}

function capabilityCounts(listed) {
  if (!jsonRecord(listed)) throw new Error("Invalid plugin capabilities")
  const counts = {}
  for (const key of categories) {
    const items = Object.hasOwn(listed, key) ? listed[key] : []
    if (!Array.isArray(items) || items.length > maxCapabilities)
      throw new Error("Invalid plugin capability list")
    for (const item of items) {
      if (!jsonRecord(item) || !capabilityTypes[key](item))
        throw new Error("Invalid plugin capability")
    }
    counts[key] = items.length
  }
  return counts
}

function optionalString(value) {
  return value === undefined || typeof value === "string"
}

function named(item) {
  return typeof item.name === "string" && optionalString(item.description)
}

function tool(item) {
  return (
    named(item) &&
    (item.effects === undefined || effects.has(item.effects)) &&
    (item.app === undefined || typeof item.app === "boolean")
  )
}

function pane(item) {
  return (
    typeof item.type === "string" &&
    typeof item.title === "string" &&
    typeof item.resourceUri === "string"
  )
}

function ingress(item) {
  return typeof item.name === "string" && optionalString(item.title) && optionalString(item.route)
}

function synchronous(fn) {
  return typeof fn === "function" && !types.isAsyncFunction(fn)
}

function syncResult(value) {
  if (!types.isPromise(value)) return value
  void value.catch(() => {})
  throw new Error("Expected synchronous plugin consent storage")
}

function snapshot(storage) {
  const result = syncResult(storage())
  if (!jsonRecord(result?.profile) || !synchronous(result.save))
    throw new Error("Invalid consent storage")
  return result
}

function outbox(storage) {
  const { profile, save } = snapshot(storage)
  profileText(profile)
  const entries = readEntries(profile)

  function persist(next) {
    const expected = profileText({ ...profile, entries: next })
    const previous = profile.entries
    profile.entries = next
    try {
      if (syncResult(save()) !== undefined) throw new Error("Unconfirmed plugin consent save")
      if (profileText(snapshot(storage).profile) !== expected)
        throw new Error("Plugin consent changed")
    } catch (error) {
      if (profile.entries === next) {
        if (previous === undefined) delete profile.entries
        else profile.entries = previous
      }
      throw error
    }
  }

  return { entries, persist }
}

function profileText(profile) {
  const text = JSON.stringify(profile) + "\n"
  if (Buffer.byteLength(text) > maxProfileBytes) throw new Error("Plugin consent profile too large")
  return text
}

function readEntries(profile) {
  if (!Object.hasOwn(profile, "entries")) return []
  if (!Array.isArray(profile.entries)) throw new Error("Invalid plugin consent entries")
  const seen = new Set()
  const entries = []
  for (const item of profile.entries) {
    const entry = readEntry(item)
    if (seen.has(entry.id)) throw new Error("Duplicate plugin consent ID")
    seen.add(entry.id)
    entries.push(entry)
  }
  return entries
}

function readEntry(item) {
  checkFields(item, ["id", "account", "key", "body"])
  const { id, account, key } = item
  if (!isMessageUuid(id)) throw new Error("Invalid plugin consent ID")
  const scoped = typeof account === "string" && /^[a-f0-9]{64}$/.test(account)
  if (account !== null && !scoped) throw new Error("Invalid plugin consent scope")
  const body = readBody(item.body)
  if (key !== keyFor(body)) throw new Error("Invalid plugin consent key")
  return { id, account, key, body }
}

function readBody(body) {
  checkFields(body, ["pluginId", "consentKey", "metadata", "noticeVersion"])
  const { metadata, pluginId } = body
  checkFields(metadata, [
    "name",
    "version",
    "publisher",
    "description",
    "ageRating",
    "capabilities"
  ])
  const fields = { ...metadata }
  if (Object.hasOwn(metadata, "ageRating")) fields.ageRating = integer(metadata.ageRating)
  const expected = consent(pluginId, fields, readCounts(metadata.capabilities))
  const valid =
    integer(body.noticeVersion) === noticeVersion &&
    expected.consentKey === body.consentKey &&
    expected.metadata.publisher === metadata.publisher
  if (!valid) throw new Error("Invalid plugin consent body")
  return expected
}

function readCounts(saved) {
  checkFields(saved, categories)
  const counts = {}
  for (const key of categories) {
    const count = integer(saved[key])
    if (count < 0 || count > maxCapabilities) throw new Error("Invalid plugin capability count")
    counts[key] = count
  }
  return counts
}

function checkFields(value, keys) {
  if (!jsonRecord(value) || Object.keys(value).some((key) => !keys.includes(key)))
    throw new Error("Invalid plugin consent record")
}

function integer(value) {
  if (Number.isSafeInteger(value)) return value
  if (JSON.isRawJSON(value)) {
    const number = Number(value.rawJSON)
    if (Number.isSafeInteger(number) && String(number) === value.rawJSON) return number
  }
  throw new Error("Invalid plugin consent number")
}
