import { hash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { publicSource } from "./conversation-visibility.mjs"
import { safeDraft } from "./provisional-answer.mjs"
import { hasHiddenTag, isMessageUuid } from "./quote-tags.mjs"
import { validId } from "./records.mjs"
import { iosDistributionEnabled } from "./settings-developer.mjs"
import { decodeRaster } from "./staging.mjs"

const fields = new Set([
  "buildId",
  "title",
  "version",
  "marketingVersion",
  "expiresAt",
  "sessionId",
  "machineId",
  "iconPNGBase64"
])

const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

function text(value, limit) {
  return (
    typeof value === "string" &&
    value.isWellFormed() &&
    !!value.trim() &&
    Buffer.byteLength(value) <= limit &&
    !/[\p{Cc}\p{Bidi_Control}<>]|:\/\/|[?&]\w+=/u.test(value) &&
    !hasHiddenTag(value) &&
    safeDraft(value)
  )
}

function label(build) {
  if (!publicSource(build) || !Object.keys(build).every((key) => fields.has(key))) return undefined
  const { buildId, title, version, marketingVersion, expiresAt, sessionId, machineId } = build
  if (
    !validId(buildId) ||
    !text(title, 256) ||
    !text(version, 64) ||
    (marketingVersion !== undefined && marketingVersion !== "" && !text(marketingVersion, 64)) ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= 0 ||
    (sessionId !== undefined && !isMessageUuid(sessionId)) ||
    (machineId !== undefined && !validId(machineId))
  )
    return undefined
  return {
    title: title.trim(),
    version: marketingVersion
      ? marketingVersion.trim() + " (" + version.trim() + ")"
      : "Build " + version.trim(),
    expires_ms: expiresAt
  }
}

async function artwork(value) {
  if (typeof value !== "string" || value.length < 32 || value.length > 65536) return undefined
  const bytes = Buffer.from(value, "base64")
  if (
    !bytes.subarray(0, 8).equals(png) ||
    bytes.toString("base64") !== value ||
    bytes.subarray(12, 16).toString("ascii") !== "IHDR" ||
    bytes.readUInt32BE(16) > 102 ||
    bytes.readUInt32BE(20) > 102
  )
    return undefined
  try {
    const { width, height, pixels } = await decodeRaster(bytes, 68, 68)
    return { key: hash("sha256", bytes), width, height, rgba: pixels.toString("base64") }
  } catch {
    return undefined
  }
}

function candidate(item, session) {
  return (
    item?.sessionId === session &&
    validId(item.id) &&
    item.role === "assistant" &&
    typeof item.isGenerating === "boolean" &&
    publicSource(item, "assistant") &&
    Array.isArray(item.iosBuilds) &&
    item.iosBuilds.length > 0 &&
    item.iosBuilds.length <= 32
  )
}

export async function iosBuildRows(get, page, session) {
  const rows = new Map()
  if (!get || !validId(session) || !publicSource(page) || !Array.isArray(page.items)) return rows
  const items = page.items.slice(-32).filter((item) => candidate(item, session))
  if (!items.length || !(await iosDistributionEnabled(get).catch(() => false))) return rows
  let available = 32
  let icons = 4
  for (const item of items.toReversed()) {
    if (!available) break
    const ids = new Set()
    const offers = []
    for (const build of item.iosBuilds) {
      const card = label(build)
      if (!card || ids.has(build.buildId)) continue
      ids.add(build.buildId)
      if (icons && build.iconPNGBase64) {
        icons--
        const icon = await artwork(build.iconPNGBase64)
        if (icon) card.icon = icon
      }
      offers.push(card)
      if (offers.length === available) break
    }
    if (offers.length) rows.set(item, offers)
    available -= offers.length
  }
  return rows
}

export function matchingBuilds(rows, page, index) {
  const item = page.items[index]
  const cards = rows?.get(item)
  if (!cards) return undefined
  const mirror = page.conversation?.[index]
  if (mirror?.iosBuilds !== undefined && !isDeepStrictEqual(mirror.iosBuilds, item.iosBuilds))
    return undefined
  return cards
}

export function addBotBuilds(events, items, rows) {
  for (const item of items) {
    const builds = rows.get(item)
    if (!builds) continue
    const at = Date.parse(item.createdAt)
    if (!Number.isFinite(at)) continue
    events.push({ at, sequence: item.sequence, message: "build:" + item.id, builds })
  }
  return events.toSorted((a, b) => a.at - b.at || a.sequence - b.sequence)
}
