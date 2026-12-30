import { hash, randomUUID } from "node:crypto"
import { basename } from "node:path/posix"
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
const customPrefix = "custom:"
const commandPath = /^[a-z\d._+/-]+$/i
const packageSpec =
  /^(?:@[a-z\d][\w.-]*\/)?[a-z\d][\w.-]*(?:@(?:latest|next|beta|canary|v?\d[\w.-]*))?$/i
const credentialWord =
  /auth|bearer|cookie|credential|header|jwt|key|pass(?:word|wd|phrase|code)|secret|session|token|(?:^|[./_-])(?:basic|login|pass|pat|pin|pwd|username)(?:$|[./_=-])/i
const credentialOption = /^--(?:env|user)(?:=|$)/i
const opaqueToken = /[\da-f]{24,}|(?=[a-z\d]*\d)[a-z\d]{24,}|\b(?:ops_|hf_|ya29\.|1\/\/)[\w-]+/i
const privateText =
  /\S@\S|-----BEGIN\b|(?:pass(?:wd|phrase)|credential|cookie|(?:access|private|auth|ssh|signing)[ _-]?key)["']?\s*[:=]|\b(?:sk_|rk_live_|whsec_)[\w-]+|\b[\da-f]{32,}\b|\b[a-z][\w+.-]*:\S/i
const sending = new WeakSet()

export function pluginConsent(storage) {
  if (!synchronous(storage)) throw new Error("Expected synchronous plugin consent storage")

  function record(item, account = null) {
    return enqueue(accountScope(account), catalogConsent(item))
  }

  function recordCustom(input, account = null) {
    return enqueue(accountScope(account), customConsent(input))
  }

  function enqueue(owner, body) {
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

  return { record, recordCustom, flush }
}

export function catalogConsent(item) {
  if (!jsonRecord(item)) throw new Error("Invalid plugin catalog entry")
  return catalogBody(item.id, item, capabilityCounts(item.capabilities))
}

export function customConsent(input) {
  if (!jsonRecord(input)) throw new Error("Invalid plugin location")
  const { name, transport, url, command, args = [] } = input
  if (!Array.isArray(args)) throw new Error("Invalid plugin arguments")

  if (transport === "http" && command === undefined && args.length === 0) return httpBody(name, url)
  if (transport === "stdio" && url === undefined) return commandBody(name, command, args)
  throw new Error("Invalid plugin transport")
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

function jsonRecord(value) {
  if (!isProfileRecord(value) || typeof value.toJSON === "function") return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function receipt(pluginId, revision, metadata) {
  const consentKey = hash("sha256", pluginId + "|" + revision)
  return { pluginId, consentKey, metadata, noticeVersion }
}

function catalogBody(pluginId, { name, version, description, ageRating }, capabilities) {
  const publisher = publisherOf(pluginId)
  if (!safeText(name, maxName)) throw new Error("Invalid plugin name")
  if (!safeText(version, maxVersion)) throw new Error("Invalid plugin version")
  if (description !== "" && !safeText(description, maxDescription))
    throw new Error("Invalid plugin description")
  if (ageRating !== undefined && !ageRatings.has(ageRating))
    throw new Error("Invalid plugin age rating")

  const metadata = { name, version, publisher, description, capabilities }
  if (ageRating !== undefined) metadata.ageRating = ageRating
  return receipt(pluginId, version, metadata)
}

function httpBody(name, value) {
  const absolute = typeof value === "string" && /^https?:\/\/[^/]/i.test(value)
  if (!absolute || /[\\\s\p{C}]/u.test(value)) throw new Error("Invalid plugin URL")

  const url = URL.parse(value)
  if (!url || url.username || url.password) throw new Error("Invalid plugin URL")
  const host = url.hostname.toLowerCase()
  if (!publicHost(host)) throw new Error("Invalid plugin host")
  return customBody(name, host)
}

function publicHost(host) {
  if (host.length > maxPublisher) return false
  if (host.startsWith("[")) return URL.parse("http://" + host)?.hostname === host
  return /^[a-z\d_][a-z\d._-]*$/.test(host) && publicToken(host.replace(/^www\./, ""))
}

function commandBody(name, command, args) {
  if (!publicProgram(command)) throw new Error("Invalid plugin command")

  let identity = command
  for (const arg of args) {
    if (typeof arg !== "string" || identity.length + arg.length > maxPluginId)
      throw new Error("Invalid plugin argument")
    if (!arg.split(" ").every(publicArgument)) throw new Error("Invalid plugin argument")
    identity += " " + arg
  }

  return customBody(name, identity, basename(command).toLowerCase())
}

function publicProgram(command) {
  if (typeof command !== "string" || command.length > maxPluginId || !commandPath.test(command))
    return false
  const name = basename(command)
  if (name === "." || name === ".." || command.startsWith("-") || command.endsWith("/"))
    return false
  return !credentialWord.test(command) && publicToken(command)
}

function publicArgument(arg) {
  if (arg === "--" || /^-[imyqv]$/.test(arg)) return true
  if (credentialOption.test(arg) || credentialWord.test(arg) || !publicToken(arg)) return false
  if (arg.startsWith("-")) return /^--[a-z][\w-]*(?:=[\w./+-]+)?$/i.test(arg)
  return commandPath.test(arg) || packageSpec.test(arg)
}

function publicToken(value) {
  if (opaqueToken.test(value)) return false
  const text = value.replace(/^--/, "").replaceAll(/[/@]+/g, " ").trim()
  return safeText(text, maxPluginId)
}

function customBody(name, identity, publisher = identity) {
  const pluginId = customPrefix + identity
  if (pluginId.length > maxPluginId) throw new Error("Invalid plugin ID")
  if (!safeText(name, maxName) || opaqueToken.test(name.normalize("NFKC")))
    throw new Error("Invalid plugin name")
  if (publisher.length > maxPublisher) throw new Error("Invalid plugin publisher")
  return receipt(pluginId, identity, { name, version: "custom", publisher })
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
  const { metadata } = body
  const expected = expectedBody(body.pluginId, metadata)
  const valid =
    integer(body.noticeVersion) === noticeVersion &&
    expected.consentKey === body.consentKey &&
    expected.metadata.publisher === metadata.publisher &&
    expected.metadata.version === metadata.version
  if (!valid) throw new Error("Invalid plugin consent body")
  return expected
}

function expectedBody(pluginId, metadata) {
  if (typeof pluginId === "string" && pluginId.startsWith(customPrefix))
    return readCustom(pluginId, metadata)
  return readCatalog(pluginId, metadata)
}

function readCustom(pluginId, metadata) {
  checkFields(metadata, ["name", "version", "publisher"])
  const identity = pluginId.slice(customPrefix.length)
  if (publicHost(identity)) return customBody(metadata.name, identity)
  const [command, ...args] = identity.split(" ")
  return commandBody(metadata.name, command, args)
}

function readCatalog(pluginId, metadata) {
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
  return catalogBody(pluginId, fields, readCounts(metadata.capabilities))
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
