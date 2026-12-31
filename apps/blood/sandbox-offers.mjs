import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"

import { builtInHarness } from "./built-in-harness.mjs"
import { record } from "./capability-fields.mjs"
import { cloneUrl } from "./clone-input.mjs"
import { localFolder } from "./launch-project.mjs"
import { localProjectGroups } from "./project-choices.mjs"
import { plainText } from "./question-fields.mjs"
import { validId, timestamp } from "./records.mjs"
import { sandboxHost } from "./sandbox-machines.mjs"

function ensure(value) {
  if (!value) throw new Error("Sandbox options changed.")
}

function source(info, nav, id) {
  if (id === "") {
    ensure(Array.isArray(nav.projects))
    return { project: "", name: "Scratch" }
  }
  const group = localProjectGroups(info, nav).find(({ choice }) => choice.id === id)
  ensure(group)
  const folder = localFolder(nav.projects, info.id, id, false)
  const project = nav.projects.find((item) => item.id === id)
  ensure(!project.isCloning && !project.deletedAt)
  ensure(plainText(folder.name, 256))
  const repoUrl = project.repoUrl
  if (repoUrl !== undefined) {
    ensure(group.choice.git && cloneUrl(repoUrl) === repoUrl)
  }
  return { ...folder, repoUrl, repoKey: project.repoKey }
}

function index(rows, field) {
  const entries = new Map()
  ensure(Array.isArray(rows) && rows.length <= 512)
  for (const row of rows) {
    ensure(record(row) && validId(row[field]))
    const key = row[field].toLowerCase()
    ensure(!entries.has(key))
    entries.set(key, row)
  }
  return entries
}

function availability(profile, status, consent) {
  const host = sandboxHost(profile.provider)
  ensure(
    host &&
      plainText(profile.name, 180) &&
      profile.name.trim() === profile.name &&
      profile.name.length
  )
  ensure(
    timestamp(profile.createdAt) && (profile.accountId === undefined || validId(profile.accountId))
  )
  ensure(
    record(profile.values) &&
      Object.values(profile.values).every(
        (value) => typeof value === "boolean" || typeof value === "string" || Number.isFinite(value)
      )
  )
  if (host === "cloud" && !consent) return "consent"
  if (!status || status.profileId !== profile.id) return "unknown"
  ensure(status.full === undefined || typeof status.full === "boolean")
  if (status.full) return "full"
  return status.disabledReason === undefined ? "" : "unavailable"
}

export function sandboxOffers({ info, cloud, keys, get, verifyLocal }) {
  const offers = new Map()
  async function load(project, harness) {
    ensure(!harness || builtInHarness(harness))
    await verifyLocal()
    const user = await keys.account()
    const folder = source(info, await get("navigation"), project)
    const consent = await cloud("sandboxConsent", {}).catch(() => undefined)
    if (consent?.userId != null) ensure(user === consent.userId)
    const agrees = consent?.agreed === true && consent.statementVersion === 1
    const profiles = index((await get("sandbox-profiles")).profiles, "id")
    const available = index((await get("sandbox-profiles/availability")).profiles, "profileId")
    const options = []
    for (const [id, profile] of profiles) {
      const reason = availability(profile, available.get(id), agrees)
      options.push({ user, folder, harness, profile, reason })
    }
    await verifyLocal()
    ensure((await keys.account()) === user)
    return options
  }
  async function inspect(project, harness) {
    offers.clear()
    const choices = []
    for (const row of await load(project, harness)) {
      const key = randomUUID()
      const { name, provider } = row.profile
      const hosted = sandboxHost(provider) === "cloud"
      choices.push({
        key,
        name,
        provider,
        online: !row.reason,
        reason: row.reason,
        hosted,
        provision: true,
        clones: !!row.folder.repoUrl
      })
      if (!row.reason) offers.set(key, structuredClone(row))
    }
    return choices
  }
  function take(key) {
    const selection = offers.get(key)
    offers.clear()
    ensure(selection)
    return selection
  }
  async function verify(reviewed) {
    const options = await load(reviewed.folder.project, reviewed.harness)
    ensure(options.some((option) => isDeepStrictEqual(option, reviewed)))
  }
  return { inspect, take, verify, clear: () => offers.clear() }
}
